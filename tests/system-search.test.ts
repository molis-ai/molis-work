import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";

import { ActionService } from "@molis-ai/molis-work-kernel";
import {
  ActionError,
  bindActionHandler,
  defineSearchEntriesAction,
  defineSubjectContextAction,
  subjectContext,
  type ActionAudience,
  type ActionAvailability,
  type ActionCallContext,
  type SearchEntry,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { SEARCH_PROVIDER_ID, searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { searchEntriesPage, bindSearchEntriesHandler, inspectActionDeclarations, ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { acquireStorageOwner, homeSqlitePath } from "@molis-ai/molis-work-storage";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { projectActionAvailability } from "@molis-ai/molis-work-app-local-host/testing";
import { SearchService, openTextSearchIndex } from "@molis-ai/molis-work-service-search";
import { TODO_ACTION_PERMISSIONS, createTodoActionHandlers, todoActions, todoManifest } from "@molis-ai/molis-work-plugin-todo";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";
import { serveTestHost, type TestHostServer } from "./fixtures/test-home.js";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";

/** `refuse`: the object is still listed, but its reader will not hand it over now (a locked document, a version kept only as a file reference). */
type Note = { id: string; title: string; body: string; version: number; secret?: boolean; refuse?: { code: string; text: string } | Error };
interface Source {
  notes: Map<string, Note>;
  lists: number;
  reads: number;
  fail: boolean;
  availability: ActionAvailability;
  /** What the reader throws for an object it no longer has; a plugin's own error need not carry an action code. */
  absent?: () => Error;
  /** The owner's listing waits on this, after calling `onList`. */
  hold?: Promise<void>;
  onList?: () => void;
}

const kinds = [{ kind: "note", title: "笔记", surface: "notes" }];
const entries = defineSearchEntriesAction("notes.search.entries", kinds, "笔记", ["notes:read"]);
const reader = defineSubjectContextAction("notes.subject.read", "note", "笔记", ["notes:read"]);
const personalKinds = [{ kind: "memo", title: "备忘", surface: "memos" }];
const personalEntries = defineSearchEntriesAction("memos.search.entries", personalKinds, "备忘", ["memos:read"], "home");

function source(notes: Note[] = []): Source {
  return { notes: new Map(notes.map(note => [note.id, note])), lists: 0, reads: 0, fail: false, availability: { available: true } };
}
function register(service: ActionService, state: Source, provider: { provider_id: string; project_id?: string; plugin_id?: string },
  capabilities: { entries?: string; reader?: string } = {}) {
  // A second provider in the same project needs its own capability ids: the registry holds one provider per (id, version, project).
  const listed = capabilities.entries ? defineSearchEntriesAction(capabilities.entries, kinds, "笔记", ["notes:read"]) : entries;
  const ownEntries = { ...listed, action: { ...listed.action, search_source: { ...listed.action.search_source!, refresh: {} } } };
  const ownReader = capabilities.reader ? defineSubjectContextAction(capabilities.reader, "note", "笔记", ["notes:read"]) : reader;
  // RAC-2738: the spread comes after the default, so a caller that passes `plugin_id: undefined` explicitly overrides `"notes"` with
  // undefined instead of keeping it. That is how the tests write a provider without its own plugin id, and why the discarded reader's
  // `where` falls back to the provider id. Not a bug — keep this order if the helper changes.
  return service.registerProvider({
    provider: { title: "笔记插件", kind: "plugin", plugin_id: provider.plugin_id ?? "notes", ...provider },
    availability: () => state.availability,
    definitions: [ownEntries, ownReader],
    handlers: [
      bindSearchEntriesHandler(ownEntries, async () => {
        state.lists += 1;
        state.onList?.();
        await state.hold;
        if (state.fail) throw new ActionError("notes.broken", "Note store unavailable", { kind: "unavailable", text_key: "common.error.unavailable" });
        return [...state.notes.values()].map((note): SearchEntry => ({ subject: { kind: "note", id: note.id }, revision: String(note.version), title: note.title,
          summary: note.secret ? "（私密）" : "", updated_at: null, content: note.secret ? "summary" : "context", open: { surface: "notes", id: note.id } }));
      }),
      { ...ownReader, handle: (_caller, input) => {
        state.reads += 1;
        const note = state.notes.get((input as { subject_id: string }).subject_id);
        if (!note) throw state.absent?.() ?? new ActionError("actions.subject_unavailable", "笔记已删除", { text_key: "" });
        if (note.refuse) throw note.refuse instanceof Error ? note.refuse : new ActionError(note.refuse.code, note.refuse.text, { text_key: "" });
        return subjectContext({ subject: { kind: "note", id: note.id }, revision: String(note.version), title: note.title, content: note.body });
      } },
    ],
  });
}
function registerPersonal(service: ActionService, memos: Note[]) {
  return service.registerProvider({
    provider: { provider_id: "memos", plugin_id: "memos", title: "备忘插件", kind: "plugin" },
    definitions: [personalEntries],
    handlers: [
      bindSearchEntriesHandler(personalEntries, () => memos.map(memo => ({ subject: { kind: "memo", id: memo.id }, revision: String(memo.version), title: memo.title,
        summary: memo.body, updated_at: null, content: "summary" as const, open: null }))),
    ],
  });
}

const owner = (project_id: string | null): ActionCallContext => ({ actor_id: "web-user", project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:read", "memos:read", "todo:read", "search:read"] });

async function fixture(t: import("node:test").TestContext, options: { beforeIndexer?: () => Promise<void>; canBackgroundRefresh?: () => boolean; background?: (run: () => Promise<void>) => Promise<void>; clock?: () => number; personalSpace?: typeof PERSONAL_SPACE_PROJECT_ID; projectTitles?: Record<string, string>; onError?: (error: unknown, where: string) => void } = {}) {
  const home = await mkdtemp(join(tmpdir(), "system-search-"));
  // The kernel's dispatch alone: an enabled plugin in its own space reaches another provider's action by default (113 P 0a, PW-6).
  const actions = new ActionService(undefined, { pluginPermits: permitsInOneSpace });
  let now = 1_000_000;
  let index = openTextSearchIndex({ homeDirectory: home });
  const make = () => new SearchService({ index, clock: options.clock ?? (() => now), budgetMs: 5_000, refreshDelayMs: 5,
    canBackgroundRefresh: options.canBackgroundRefresh, background: options.background,
    indexer: async project_id => {
      if (options.beforeIndexer) await options.beforeIndexer();
      return { client: actions, caller: owner(project_id) };
    }, personalSpace: options.personalSpace, projects: async () => Object.entries(options.projectTitles ?? {}).map(([project_id, title]) => ({ project_id, title, open: true })), ...(options.onError ? { onError: options.onError } : {}) });
  let search = make();
  t.after(async () => { await search.close(); index.close(); await rm(home, { recursive: true, force: true }); });
  return {
    home, actions,
    get index() { return index; },
    get search() { return search; },
    tick(ms: number) { now += ms; },
    async reopen(damage: "none" | "remove" | "corrupt" | "version" = "none") {
      await search.close(); index.close();
      if (damage === "remove" || damage === "corrupt") for (const suffix of ["", "-wal", "-shm"]) { const file = homeSqlitePath(home, "search") + suffix; if (existsSync(file)) rmSync(file); }
      if (damage === "corrupt") writeFileSync(homeSqlitePath(home, "search"), Buffer.alloc(8192, 0x5a));
      if (damage === "version") {
        const db = new DatabaseSync(homeSqlitePath(home, "search"));
        try { db.exec("UPDATE search_meta SET value = '2' WHERE key = 'schema'"); } finally { db.close(); }
      }
      index = openTextSearchIndex({ homeDirectory: home }); search = make();
    },
  };
}
const ask = (f: { actions: ActionService; search: SearchService }, caller: ActionCallContext, query: string, extra: Record<string, unknown> = {}) =>
  f.search.query({ client: f.actions, caller }, { query, ...extra });
const ids = (response: { hits: Array<{ subject: { id: string } }> }) => response.hits.map(hit => hit.subject.id).sort();

test("SLIM-20-L1d exact search returns every matching document and matches past the former body cutoff", async t => {
  const f = await fixture(t);
  const notes = Array.from({ length: 407 }, (_, index) => ({
    id: `n${index}`, title: "inventory", version: 1, body: index === 406 ? "stock ".repeat(6000) + "amberquartz" : "stock",
  }));
  register(f.actions, source(notes), { provider_id: "inventory", project_id: "a" });
  const page = await ask(f, owner("a"), "inventory", { limit: 400 });
  assert.equal(page.hits.length, 400);
  assert.ok(page.next_cursor);
  const rest = await ask(f, owner("a"), "inventory", { limit: 400, cursor: page.next_cursor });
  assert.equal(rest.next_cursor, null);
  assert.deepEqual([...ids(page), ...ids(rest)].sort(), notes.map(row => row.id).sort());
  assert.deepEqual(ids(await ask(f, owner("a"), "amberquartz")), ["n406"]);
});

test("X1-08 search relists an unversioned source and a source without refresh participation on every open", async t => {
  for (const versioned of [true, false]) {
    const f = await fixture(t);
    const definition = versioned ? entries : { ...entries, action: { ...entries.action,
      search_source: { ...entries.action.search_source!, refresh: {} } } };
    let generation = 0, calls = 0;
    f.actions.registerProvider({ provider: { kind: "plugin", plugin_id: "notes", provider_id: "notes", project_id: "a", title: "Notes" },
      definitions: [definition], handlers: [bindActionHandler(definition, () => {
        calls++;
        return { entries: [{ subject: { kind: "note", id: String(generation) }, revision: String(generation), title: "quartz", summary: "",
          updated_at: null, content: "summary" as const, open: null }], next_cursor: null, ...(versioned ? { collection_revision: String(generation) } : {}) };
      })] });
    assert.deepEqual(ids(await ask(f, owner("a"), "quartz")), ["0"]);
    generation++;
    assert.deepEqual(ids(await ask(f, owner("a"), "quartz")), ["1"]);
    assert.equal(calls, 2);
  }
});

test("QEA-12 a cancelled query does not cancel the shared index or duplicate the next query's reads", async t => {
  const f = await fixture(t);
  const notes = source([{ id: "one", title: "quartz", body: "quartz body", version: 1 }]);
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
  notes.onList = () => entered.resolve(); notes.hold = released.promise;
  const abort = new AbortController(), reason = new ActionError("actions.cancelled", "query abandoned", { text_key: "" });
  const first = assert.rejects(ask(f, { ...owner("a"), signal: abort.signal }, "quartz"), error => error === reason);
  try {
    await entered.promise;
    abort.abort(reason);
    const next = ask(f, owner("a"), "quartz");
    released.resolve();
    await first;
    assert.deepEqual(ids(await next), ["one"]);
    assert.equal(notes.lists, 1, "the next caller joins the existing owner refresh");
    assert.equal(notes.reads, 1, "the shared owner reads each body once");
    assert.equal(indexedDocuments(f.index, "a")[0]?.content, "quartz body", "the shared index really persisted the body");
  } finally { released.resolve(); }
});

test("QEA-11 opening personal-space results preserves the original caller's cancellation", async t => {
  const f = await fixture(t, { personalSpace: PERSONAL_SPACE_PROJECT_ID });
  register(f.actions, source([{ id: "one", title: "quartz", body: "quartz body", version: 1 }]), { provider_id: "personal-notes", project_id: PERSONAL_SPACE_PROJECT_ID });
  const hit = (await ask(f, owner(PERSONAL_SPACE_PROJECT_ID), "quartz")).hits[0]!;
  assert.deepEqual(hit.partition_label, { kind: "personal", partition_id: PERSONAL_SPACE_PROJECT_ID });
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
  const abort = new AbortController(), reason = new ActionError("actions.cancelled", "open abandoned", { text_key: "" });
  const invoke = f.actions.invoke.bind(f.actions);
  t.mock.method(f.actions, "invoke", async (...args: Parameters<typeof invoke>) => {
    if (args[1].capability_id === reader.capability_id) { entered.resolve(); await released.promise; }
    return invoke(...args);
  });
  const opening = f.search.open({ client: f.actions, caller: { ...owner("a"), signal: abort.signal } }, { hit_id: hit.hit_id });
  const rejected = assert.rejects(opening, error => error === reason);
  try { await entered.promise; abort.abort(reason); released.resolve(); await rejected; }
  finally { released.resolve(); }
  assert.equal((await f.search.open({ client: f.actions, caller: owner("a") }, { hit_id: hit.hit_id })).state, "ok");
});
/** Every document the index holds for one project, with its text: the catalog's pages, each entry read back whole by its key. */
function indexedDocuments(index: ReturnType<typeof openTextSearchIndex>, project: string) {
  const rows: NonNullable<ReturnType<typeof index.document>>[] = [];
  for (let cursor: string | null | undefined; cursor !== null;) {
    const page = index.catalog(project, cursor);
    for (const entry of page.entries) { const row = index.document(entry.source_key, entry.kind, entry.object_id); if (row) rows.push(row); }
    cursor = page.next_cursor;
  }
  return rows;
}

async function waitForBackground(done: () => boolean): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!done()) {
    assert.ok(performance.now() < deadline, "the background refresh completes without a foreground query");
    await setImmediate();
  }
}

function holdNextProjectListing(t: TestContext, actions: ActionService, project: string) {
  const held = { arrived: false, release: Promise.withResolvers<void>() };
  t.after(() => held.release.resolve());
  const invoke = actions.invoke.bind(actions);
  t.mock.method(actions, "invoke", async (...args: Parameters<typeof invoke>) => {
    const result = await invoke(...args);
    if (!held.arrived && args[0].project_id === project && args[1].capability_id === entries.capability_id) {
      held.arrived = true;
      await held.release.promise;
    }
    return result;
  });
  return held;
}

test("search source protocol rejects declarations that do not honor the canonical contract", () => {
  assert.deepEqual(inspectActionDeclarations([entries, reader, personalEntries], undefined), []);
  const broken = { ...entries, action: { ...entries.action, search_source: { kinds: [{ kind: "other", title: "别的", surface: "notes" }] } } };
  assert.match(inspectActionDeclarations([broken], undefined).join(), /search source protocol/);
  const badSurface = { ...entries, action: { ...entries.action, search_source: { kinds: [{ kind: "note", title: "笔记", surface: "not a surface" }] } } };
  assert.match(inspectActionDeclarations([badSurface], undefined).join(), /search source protocol/);
  const loose = { ...entries, action: { ...entries.action, output_schema: { type: "object" } } };
  assert.match(inspectActionDeclarations([loose], undefined).join(), /search source protocol/);
  // A source may be narrower than the default, never closed to the local person who builds the index.
  const localOnly = defineSearchEntriesAction("notes.local.search.entries", [{ kind: "note", title: "笔记", surface: "notes" }], "本机笔记", ["notes:read"], "project", ["user"]);
  assert.deepEqual(localOnly.action.audiences, ["user"]);
  assert.deepEqual(inspectActionDeclarations([localOnly], undefined), []);
  const agentOnly = { ...entries, action: { ...entries.action, audiences: ["agent", "mcp"] } };
  assert.match(inspectActionDeclarations([agentOnly], undefined).join(), /search source protocol/);
  const page = searchEntriesPage([3, 1, 2].map(n => ({ subject: { kind: "note", id: `n${n}` }, revision: "1", title: "", summary: "", updated_at: null, content: "summary" as const, open: null })), { cursor: null, limit: 2 }, "fixture");
  assert.deepEqual(page.entries.map(entry => entry.subject.id), ["n1", "n2"]);
  const rest = searchEntriesPage([3, 1, 2].map(n => ({ subject: { kind: "note", id: `n${n}` }, revision: "1", title: "", summary: "", updated_at: null, content: "summary" as const, open: null })), { cursor: page.next_cursor, limit: 2 }, "fixture");
  assert.deepEqual(rest.entries.map(entry => entry.subject.id), ["n3"]);
  assert.equal(rest.next_cursor, null);
  assert.equal(rest.collection_revision, page.collection_revision);
});

test("content that was never opened is found: Chinese, short words, prefixes, full-width and mixed text", async t => {
  const f = await fixture(t);
  const notes = source([
    { id: "plan", title: "第四季度计划要点", body: "预算控制在50万以内。上线前完成法务审核。", version: 1 },
    { id: "design", title: "Molis Work 搜索设计", body: "search-v2方案 与 OKR 对齐；Q4 目标", version: 1 },
    { id: "noise", title: "无关", body: "预先算好控制台的数据", version: 1 },
  ]);
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  const first = await ask(f, owner("a"), "预算");
  assert.deepEqual(ids(first), ["plan"]);
  assert.equal(first.status, "complete");
  assert.equal(first.hits[0]!.open?.surface, "notes");
  assert.equal(first.hits[0]!.locator.field, "content");
  assert.equal(first.hits[0]!.locator.text, "预算");
  assert.deepEqual(first.hits[0]!.snippet.slice(first.hits[0]!.highlights[0]![0], first.hits[0]!.highlights[0]![1]), "预算");
  for (const [query, expected] of [["法务", ["plan"]], ["Q4", ["design"]], ["q4", ["design"]], ["ＯＫＲ", ["design"]], ["sea", ["design"]], ["search方案", ["design"]],
    ["50万", ["plan"]], ["控制", ["noise", "plan"]], ["算控", ["plan"]], ["季度 预算", ["plan"]], ["不存在的词", []]] as const) {
    assert.deepEqual(ids(await ask(f, owner("a"), query)), [...expected].sort(), query);
  }
  // One pass read every body once; later queries reuse the index.
  assert.equal(notes.reads, 3);
});

test("create, change and delete are reflected after the owner's command settles, from any entry", async t => {
  const f = await fixture(t);
  const notes = source([{ id: "n1", title: "周报", body: "本周完成支付接入", version: 1 }]);
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  assert.deepEqual(ids(await ask(f, owner("a"), "支付")), ["n1"]);
  notes.notes.set("n2", { id: "n2", title: "新建的", body: "支付回调重试", version: 1 });
  notes.notes.set("n1", { id: "n1", title: "周报", body: "本周完成对账", version: 2 });
  f.search.markChanged("notes-a", "a");
  assert.deepEqual(ids(await ask(f, owner("a"), "支付")), ["n2"]);
  assert.deepEqual(ids(await ask(f, owner("a"), "对账")), ["n1"]);
  const readsBefore = notes.reads;
  notes.notes.delete("n2");
  f.search.markChanged("notes-a", "a");
  assert.deepEqual(ids(await ask(f, owner("a"), "支付")), []);
  assert.equal(notes.reads, readsBefore, "a removal reads no bodies");
  // X1-08 elapsed time cannot invalidate a revisioned source. Only its own partition and search revision can.
  notes.notes.set("n3", { id: "n3", title: "后台写入", body: "同步来的对账单", version: 1 });
  assert.deepEqual(ids(await ask(f, owner("a"), "对账单")), []);
  const lists = notes.lists, revision = f.index.sources().find(record => record.provider_id === "notes-a")!.collection_revision!;
  f.tick(61_000); f.search.markChanged("notes-a", "a", revision); f.search.markChanged("notes-a", "b", "other");
  assert.deepEqual(ids(await ask(f, owner("a"), "对账单")), []); assert.equal(notes.lists, lists);
  f.search.markChanged("notes-a", "a", "next");
  assert.deepEqual(ids(await ask(f, owner("a"), "对账单")), ["n3"]);
});

test("project, personal and grant scopes: nothing leaks to a caller who cannot read the source", async t => {
  const f = await fixture(t, { projectTitles: { a: "甲项目", b: "乙项目" } });
  register(f.actions, source([{ id: "a1", title: "A 项目合同", body: "甲方付款条款", version: 1 }]), { provider_id: "notes", project_id: "a" });
  register(f.actions, source([{ id: "b1", title: "B 项目合同", body: "乙方付款条款", version: 1 }]), { provider_id: "notes", project_id: "b" });
  registerPersonal(f.actions, [{ id: "m1", title: "个人备忘：付款", body: "记得付款", version: 1 }]);
  const visible = await ask(f, owner("a"), "付款");
  assert.deepEqual(ids(visible), ["a1", "m1"]);
  assert.deepEqual(visible.hits.find(hit => hit.subject.id === "a1")!.partition_label, { kind: "project", partition_id: "a", title: "甲项目" });
  assert.equal(visible.hits.find(hit => hit.subject.id === "m1")!.partition_label, null);
  assert.deepEqual(ids(await ask(f, owner("b"), "付款")), ["b1", "m1"]);
  assert.deepEqual(ids(await ask(f, owner("a"), "付款", { scope: "project" })), ["a1"]);
  assert.deepEqual(ids(await ask(f, owner("a"), "付款", { scope: "personal" })), ["m1"]);
  assert.deepEqual(ids(await ask(f, owner(null), "付款")), ["m1"]);
  await assert.rejects(ask(f, owner(null), "付款", { scope: "project" }), (error: { code?: string }) => error.code === "actions.project_required");
  // An external client granted only the personal source sees only it; the project's notes stay invisible.
  const client: ActionCallContext = { actor_id: "mcp-client", project_id: "a", audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp-client" }, permissions: ["memos:read", "search:read"],
    allowed_actions: [{ capability_id: personalEntries.capability_id, provider_id: "memos" }] };
  assert.deepEqual(ids(await ask(f, client, "付款")), ["m1"]);
  // Granted the listing but not the reader: titles and summaries only, never reader-provided body text.
  const listingOnly: ActionCallContext = { ...client, permissions: ["notes:read", "search:read"], allowed_actions: [{ capability_id: entries.capability_id, provider_id: "notes" }] };
  assert.deepEqual(ids(await ask(f, listingOnly, "甲方")), []);
  assert.deepEqual(ids(await ask(f, listingOnly, "合同")), []);
  const withReader: ActionCallContext = { ...listingOnly, allowed_actions: [...listingOnly.allowed_actions!, { capability_id: reader.capability_id, provider_id: "notes" }] };
  assert.deepEqual(ids(await ask(f, withReader, "甲方")), ["a1"]);
  // Opening checks the same authority again.
  const hit = (await ask(f, owner("a"), "甲方")).hits[0]!;
  assert.equal((await f.search.open({ client: f.actions, caller: withReader }, { hit_id: hit.hit_id })).state, "ok");
  assert.equal((await f.search.open({ client: f.actions, caller: client }, { hit_id: hit.hit_id })).state, "unavailable");
  // Another project's hit opens for the person acting directly (BLIND-21), never for a client of that project.
  assert.equal((await f.search.open({ client: f.actions, caller: owner("b") }, { hit_id: hit.hit_id })).state, "ok");
  assert.equal((await f.search.open({ client: f.actions, caller: { ...client, project_id: "b" } }, { hit_id: hit.hit_id })).state, "unavailable");
});

test("a plugin searches and opens only its own space: no Home-wide personal content and no other project, whatever scope it asks for", async t => {
  // Batch 113 P3: a project plugin reaches Home actions only as far as the space it runs in.
  const f = await fixture(t);
  register(f.actions, source([{ id: "a1", title: "A 项目合同", body: "甲方付款条款", version: 1 }]), { provider_id: "notes", project_id: "a" });
  register(f.actions, source([{ id: "b1", title: "B 项目合同", body: "乙方付款条款", version: 1 }]), { provider_id: "notes", project_id: "b" });
  registerPersonal(f.actions, [{ id: "m1", title: "个人备忘：付款", body: "记得付款", version: 1 }]);
  const plugin: ActionCallContext = { actor_id: "plugin:probe", project_id: "a", audience: "plugin", principal: { kind: "plugin", plugin_uuid: "0c4b7a52-3a51-4f0b-9a3e-1d9f1b6b7c11" },
    permissions: ["notes:read", "memos:read", "search:read"] };
  assert.deepEqual(ids(await ask(f, plugin, "付款")), ["a1"]);
  assert.deepEqual(ids(await ask(f, plugin, "付款", { scope: "all" })), ["a1"]);
  assert.deepEqual(ids(await ask(f, plugin, "付款", { scope: "personal" })), []);
  assert.deepEqual(ids(await ask(f, { ...plugin, project_id: null }, "付款")), [], "a plugin with no space finds nothing");
  const memo = (await ask(f, owner("a"), "备忘")).hits[0]!, other = (await ask(f, owner("b"), "乙方")).hits[0]!, own = (await ask(f, owner("a"), "甲方")).hits[0]!;
  assert.equal((await f.search.open({ client: f.actions, caller: plugin }, { hit_id: memo.hit_id })).state, "unavailable");
  assert.equal((await f.search.open({ client: f.actions, caller: plugin }, { hit_id: other.hit_id })).state, "unavailable");
  assert.equal((await f.search.open({ client: f.actions, caller: plugin }, { hit_id: own.hit_id })).state, "ok");
});

test("a source revoked while the query waits for the index answers nothing from that query", async t => {
  const f = await fixture(t);
  const notes = source([{ id: "a1", title: "A 项目合同", body: "甲方付款条款", version: 1 }]);
  register(f.actions, notes, { provider_id: "notes", project_id: "a" });
  // The owner's listing is held so the query is mid-wait when the external client loses the source and its reader.
  let release!: () => void, listing!: () => void;
  const listed = new Promise<void>(resolve => { listing = resolve; });
  notes.hold = new Promise<void>(resolve => { release = resolve; });
  notes.onList = listing;
  const granted = [{ capability_id: entries.capability_id, provider_id: "notes" }, { capability_id: reader.capability_id, provider_id: "notes" }];
  const client: ActionCallContext = { actor_id: "mcp-client", project_id: "a", audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp-client" }, permissions: ["notes:read", "search:read"], allowed_actions: granted };
  const pending = ask(f, client, "合同");
  await listed;
  granted.splice(0);
  release();
  const answered = await pending;
  assert.deepEqual(ids(answered), [], "the hit the client could read when the query started is not returned once the grant is gone");
  assert.equal(answered.status, "empty_scope", "nor is the revoked source reported");
  assert.deepEqual(answered.sources, []);
  assert.deepEqual(ids(await ask(f, owner("a"), "合同")), ["a1"], "the owner's index still holds it");
});

// Todo keeps one library in each partition (batch 108): each partition's todos are indexed with that partition and nowhere else, and the
// personal space's are the person's own.
test("a partition plugin's source is searched with its partition: Todo's todos stay where they are", async t => {
  const f = await fixture(t);
  const person = (project_id: string | null): ActionCallContext => ({ actor_id: "web-user", project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...TODO_ACTION_PERMISSIONS, "search:read"] });
  for (const partition of ["a", "b", "personal"]) {
    const store = openTodoStore(f.home, () => new Date("2026-10-01T10:00:00Z"), partition);
    t.after(() => store.close());
    f.actions.registerProvider({ provider: { provider_id: todoManifest.plugin_uuid, plugin_id: todoManifest.plugin_uuid, title: "待办", kind: "plugin", project_id: partition },
      definitions: [...todoManifest.actions!], handlers: createTodoActionHandlers({ ...ownPartitionStores(run => run(store)), today: () => "2026-10-01" }) });
  }
  await f.actions.invoke(person("a"), todoActions.create, { title: "复盘付款节奏（A）" });
  await f.actions.invoke(person("b"), todoActions.create, { title: "复盘付款节奏（B）" });
  await f.actions.invoke(person("personal"), todoActions.create, { title: "复盘付款节奏（个人）" });
  const titles = async (caller: ActionCallContext, extra: Record<string, unknown> = {}) =>
    (await f.search.query({ client: f.actions, caller }, { query: "付款节奏", ...extra })).hits.map(hit => hit.title).sort();
  assert.deepEqual(await titles(person("a"), { scope: "project" }), ["复盘付款节奏（A）"]);
  assert.deepEqual(await titles(person("b"), { scope: "project" }), ["复盘付款节奏（B）"]);
  assert.deepEqual(await titles(person("personal"), { scope: "project" }), ["复盘付款节奏（个人）"]);
});

test("summary-only content keeps its body out of the index", async t => {
  const f = await fixture(t);
  const notes = source([{ id: "s1", title: "加密材料", body: "只在原处解密的正文", version: 1, secret: true }]);
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  assert.deepEqual(ids(await ask(f, owner("a"), "加密")), ["s1"]);
  assert.deepEqual(ids(await ask(f, owner("a"), "解密")), []);
  assert.equal(notes.reads, 0, "a summary-only entry is never read for indexing");
});

test("open verifies the object: a deleted one is reported and leaves the index", async t => {
  const f = await fixture(t);
  const notes = source([{ id: "gone", title: "要删的", body: "临时方案", version: 1 }]);
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  const hit = (await ask(f, owner("a"), "临时")).hits[0]!;
  const ok = await f.search.open({ client: f.actions, caller: owner("a") }, { hit_id: hit.hit_id });
  assert.equal(ok.state, "ok");
  assert.deepEqual(ok.state === "ok" && ok.open, { surface: "notes", id: "gone" });
  notes.notes.delete("gone");
  const missing = await f.search.open({ client: f.actions, caller: owner("a") }, { hit_id: hit.hit_id });
  assert.equal(missing.state, "missing");
  assert.deepEqual(ids(await ask(f, owner("a"), "临时")), []);
  await assert.rejects(f.search.open({ client: f.actions, caller: owner("a") }, { hit_id: "not-a-hit" }), { code: "actions.input_invalid", text_key: "workbench.search.error.hit-stale" });
});

test("open on a listed object whose reader refuses reports it unavailable and keeps it searchable; only the owner's listing proves it gone", async t => {
  const pack = shippedPagePack("workbench", "en");
  t.after(installTextForTest({ locale: "en", packs: [pack] }));
  const f = await fixture(t);
  const notes = source([
    { id: "open", title: "预算 公开", body: "正文", version: 1 },
    { id: "locked", title: "预算 加密", body: "", version: 1, secret: true, refuse: new ActionError("actions.subject_unavailable", "Note locked", { text_key: "common.error.forbidden" }) },
  ]);
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  const first = await ask(f, owner("a"), "预算");
  assert.deepEqual(ids(first), ["locked", "open"]);
  const hit = first.hits.find(candidate => candidate.subject.id === "locked")!;
  const refused = await f.search.open({ client: f.actions, caller: owner("a") }, { hit_id: hit.hit_id });
  assert.equal(refused.state, "unavailable", "the owner still lists it: it is locked, not deleted");
  assert.equal(refused.state === "unavailable" && refused.reason, pack.messages["common.error.forbidden"]);
  // The source's own listing is unchanged, so the next pass must not need a change to bring the hit back.
  const lists = notes.lists;
  f.tick(61_000);
  const later = await ask(f, owner("a"), "预算");
  assert.equal(notes.lists, lists, "elapsed time keeps the same revision");
  assert.deepEqual(ids(later), ["locked", "open"], "a refusal never removes a listed object from the shared index");
  assert.equal(later.status, "complete");
  // Once the owner stops listing it, opening confirms the deletion and the object leaves the index.
  notes.notes.delete("locked");
  assert.equal((await f.search.open({ client: f.actions, caller: owner("a") }, { hit_id: hit.hit_id })).state, "missing");
  assert.deepEqual(ids(await ask(f, owner("a"), "预算")), ["open"]);
});

test("the wording of a reader's refusal never decides that an object was deleted", async t => {
  const f = await fixture(t);
  const notes = source([
    { id: "busy", title: "周报 忙", body: "", version: 1, secret: true, refuse: { code: "notes.busy", text: "笔记库忙，这条内容已删除或不存在的说法只是个误报" } },
    { id: "odd", title: "周报 反常", body: "", version: 1, secret: true, refuse: { code: "notes.not_found", text: "找不到" } },
  ]);
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  const found = await ask(f, owner("a"), "周报");
  assert.deepEqual(ids(found), ["busy", "odd"]);
  for (const hit of found.hits) {
    const opened = await f.search.open({ client: f.actions, caller: owner("a") }, { hit_id: hit.hit_id });
    assert.equal(opened.state, "unavailable", `${hit.subject.id}: the reader says no, the listing still has it`);
  }
  assert.deepEqual(ids(await ask(f, owner("a"), "周报")), ["busy", "odd"]);
});

test("whatever error the reader throws, only the owner's listing decides between deleted and unavailable", async t => {
  const f = await fixture(t);
  // A plugin's own "not found" is a plain Error with no code at all (a plugin's reader), and a listed object can fail with any other error.
  const notes = source([
    { id: "plain", title: "实验 普通", body: "正文", version: 1 },
    { id: "coded", title: "实验 带码", body: "正文", version: 1 },
    { id: "kept", title: "实验 还在", body: "", version: 1, secret: true, refuse: new Error("读取器忙") },
  ]);
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  const found = await ask(f, owner("a"), "实验");
  assert.deepEqual(ids(found), ["coded", "kept", "plain"]);
  const hitOf = (id: string) => found.hits.find(hit => hit.subject.id === id)!.hit_id;
  const open = (id: string) => f.search.open({ client: f.actions, caller: owner("a") }, { hit_id: hitOf(id) });
  notes.absent = () => new Error("实验不存在");
  assert.equal((await open("kept")).state, "unavailable", "a plain Error on an object the owner still lists is not a deletion");
  // The owner stopped listing "plain": its reader throws a plain Error, and the listing confirms the deletion.
  notes.notes.delete("plain");
  assert.equal((await open("plain")).state, "missing", "a plain Error from the reader still ends with the owner's listing, which no longer has it");
  // The same with an error code nobody here knows.
  notes.absent = () => Object.assign(new Error("没有这个实验"), { code: "notes.gone" });
  notes.notes.delete("coded");
  assert.equal((await open("coded")).state, "missing");
  assert.deepEqual(ids(await ask(f, owner("a"), "实验")), ["kept"], "both deletions left the index; the listed one stayed");
});

test("Ruling A1 (P1-02): permission refusals during search.open return unavailable without re-listing or purging the shared index", async t => {
  const f = await fixture(t);
  let hideFromListing = false;
  const privEntries = defineSearchEntriesAction("priv.search.entries", kinds, "私密笔记", ["notes:read"]);
  const privReader = defineSubjectContextAction("priv.subject.read", "note", "私密笔记", ["notes:read"]);
  let listCalls = 0;
  f.actions.registerProvider({
    provider: { provider_id: "priv-a", project_id: "a", plugin_id: "priv", title: "私密笔记插件", kind: "plugin" },
    definitions: [privEntries, privReader],
    handlers: [
      bindSearchEntriesHandler(privEntries, async () => {
        listCalls += 1;
        if (hideFromListing) return [];
        return [
          { subject: { kind: "note", id: "priv-1" }, revision: "1", title: "密钥 私有副本", summary: "", updated_at: null, content: "summary", open: { surface: "priv", id: "priv-1" } },
          { subject: { kind: "note", id: "priv-2" }, revision: "1", title: "密钥 权限拒绝", summary: "", updated_at: null, content: "summary", open: { surface: "priv", id: "priv-2" } },
        ];
      }),
      {
        ...privReader,
        handle: (_caller, input) => {
          const id = (input as { subject_id: string }).subject_id;
          if (id === "priv-1") throw new ActionError("shelf.forbidden", "敏感材料仅本人可见，AI 与插件不可读取内容", { text_key: "" });
          throw new ActionError("actions.forbidden", "无权读取", { text_key: "" });
        },
      },
    ],
  });
  const found = await ask(f, owner("a"), "密钥");
  assert.deepEqual(ids(found), ["priv-1", "priv-2"]);
  // Even when the owner's listing omits the item for a restricted caller, a permission error from the reader
  // MUST NOT trigger findEntry / index.remove or misreport the hit as "missing".
  hideFromListing = true;
  const listsBefore = listCalls;
  for (const hit of found.hits) {
    const opened = await f.search.open({ client: f.actions, caller: owner("a") }, { hit_id: hit.hit_id });
    assert.equal(opened.state, "unavailable", `${hit.subject.id}: forbidden reader must report unavailable, never missing`);
  }
  assert.equal(listCalls, listsBefore, "forbidden refusal must not fall through to owner listing");
  hideFromListing = false;
  assert.deepEqual(ids(await ask(f, owner("a"), "密钥")), ["priv-1", "priv-2"], "shared index entries stay intact after forbidden open");
});

test("a failing source keeps what it had, reports it, and recovers", async t => {
  const pack = shippedPagePack("workbench", "en");
  // A process holds one text context at a time: the English one is taken back before the Japanese one is installed, and put back after it.
  let restoreText = installTextForTest({ locale: "en", packs: [pack] });
  t.after(() => restoreText());
  const f = await fixture(t);
  const notes = source([{ id: "kept", title: "稳定内容", body: "索引里保留的正文", version: 1 }]);
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  assert.deepEqual(ids(await ask(f, owner("a"), "保留")), ["kept"]);
  notes.fail = true;
  notes.notes.clear();
  f.search.markChanged("notes-a", "a");
  const failing = await ask(f, owner("a"), "保留");
  assert.deepEqual(ids(failing), ["kept"], "a failed pass never deletes");
  assert.equal(failing.status, "partial");
  assert.equal(failing.sources[0]!.state, "stale");
  assert.deepEqual(JSON.parse(f.index.sources()[0]!.error!), { code: "notes.broken", text_key: "common.error.unavailable" });
  assert.equal(failing.sources[0]!.reason, pack.messages["common.error.unavailable"]);
  const ja = shippedPagePack("workbench", "ja");
  restoreText();
  restoreText = installTextForTest({ locale: "ja", packs: [ja] });
  try {
    const status = await f.search.status({ client: f.actions, caller: owner("a") }, {});
    assert.equal(status.sources[0]!.reason, ja.messages["common.error.unavailable"]);
  } finally { restoreText(); restoreText = installTextForTest({ locale: "en", packs: [pack] }); }
  notes.fail = false;
  f.tick(11_000);
  const recovered = await ask(f, owner("a"), "保留");
  assert.deepEqual(ids(recovered), []);
  assert.equal(recovered.status, "complete");
  assert.equal(recovered.sources[0]!.state, "ready");
});

test("BRC-04 · background refresh keeps scope fanout, live refusal and unregister cleanup", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const errors: unknown[] = [];
  const f = await fixture(t, { onError: error => errors.push(error) });
  const old = (id: string): Note => ({ id, title: id, body: "old", version: 1 });
  const denied = source([old("denied")]), healthy = source([old("healthy")]), shared = source([old("shared")]);
  register(f.actions, denied, { provider_id: "denied", project_id: "a" });
  register(f.actions, healthy, { provider_id: "healthy", project_id: "a" }, { entries: "healthy.search.entries", reader: "healthy.subject.read" });
  const unregister = register(f.actions, shared, { provider_id: "shared" }, { entries: "shared.search.entries", reader: "shared.subject.read" });
  const memos = [old("memo")];
  registerPersonal(f.actions, memos);
  assert.deepEqual(ids(await ask(f, owner("a"), "old", { scope: "project" })), ["denied", "healthy", "shared"]);
  assert.deepEqual(ids(await ask(f, owner("b"), "old", { scope: "project" })), ["shared"]);
  assert.deepEqual(ids(await ask(f, owner(null), "old")), ["memo"]);

  const discover = f.actions.discover.bind(f.actions);
  const discovered: Array<string | null> = [];
  t.mock.method(f.actions, "discover", (caller: ActionCallContext) => {
    const views = discover(caller);
    discovered.push(caller.project_id);
    // The directory still offers the source. Its listing must go through the action's current policy.
    if (caller.project_id === "a") denied.availability = { available: false, code: "actions.forbidden", reason: "grant revoked after discover" };
    return views;
  });
  const next = (id: string): Note => ({ id, title: id, body: "new", version: 2 });
  denied.notes.set("denied", next("denied"));
  healthy.notes.set("healthy", next("healthy"));
  shared.notes.set("shared", next("shared"));
  memos[0] = next("memo");
  for (const provider of ["denied", "healthy", "shared"]) f.search.markChanged(provider, "a");
  f.search.markChanged("memos", null);
  t.mock.timers.tick(5);
  const projectBodies = (project: string) => Object.fromEntries(indexedDocuments(f.index, project).map(row => [row.object_id, row.content]));
  const memo = f.index.sources().find(row => row.provider_id === "memos");
  assert.ok(memo);
  await waitForBackground(() => projectBodies("a").healthy === "new" && projectBodies("a").shared === "new"
    && f.index.document(memo.source_key, "memo", "memo")?.summary === "new" && errors.length > 0);
  assert.deepEqual(projectBodies("a"), { denied: "old", healthy: "new", shared: "new" });
  assert.deepEqual(projectBodies("b"), { shared: "old" });
  assert.equal(denied.lists, 1, "the refused refresh never enters the listing handler");
  assert.equal(denied.reads, 1, "the refused refresh never reads the replacement body");
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof ActionError && errors[0].code === "actions.forbidden");
  assert.deepEqual(discovered.map(scope => scope ?? "home").sort(), ["a", "home"]);

  discovered.length = 0;
  unregister();
  f.search.markRegistration("shared", null);
  t.mock.timers.tick(5);
  await waitForBackground(() => f.index.sources().every(row => row.provider_id !== "shared"));
  assert.deepEqual(discovered.sort(), ["a", "b"], "a Home registration covers each known project even when recently reconciled");
  assert.deepEqual(projectBodies("a"), { denied: "old", healthy: "new" });
  assert.deepEqual(projectBodies("b"), {});
});

test("BRC-04 · a second window keeps its latest revision and another project proceeds", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  const note = (version: number): Note => ({ id: "note", title: "Indexed note", body: `revision ${version}`, version });
  const a = source([note(1)]), b = source([note(1)]);
  register(f.actions, a, { provider_id: "notes-a", project_id: "a" });
  register(f.actions, b, { provider_id: "notes-b", project_id: "b" });
  for (const project of ["a", "b"]) assert.deepEqual(ids(await ask(f, owner(project), "Indexed", { scope: "project" })), ["note"]);

  const revision = (project: string) => indexedDocuments(f.index, project)[0]?.revision;
  const first = holdNextProjectListing(t, f.actions, "a");
  try {
    a.notes.set("note", note(2));
    f.search.markChanged("notes-a", "a");
    t.mock.timers.tick(5);
    await waitForBackground(() => first.arrived);
    a.notes.set("note", note(3));
    b.notes.set("note", note(2));
    f.search.markChanged("notes-a", "a");
    f.search.markChanged("notes-b", "b");
    t.mock.timers.tick(5);
    await waitForBackground(() => revision("b") === "2");
    assert.equal(revision("a"), "1", "the held response has already captured revision 2");
  } finally { first.release.resolve(); }
  await waitForBackground(() => revision("a") === "3");
  assert.equal(a.lists, 3, "initial listing followed by one per dirty window");
});

test("BRC-04 · a late listing cannot restore an unregistered source", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  const note: Note = { id: "note", title: "Indexed note", body: "old", version: 1 };
  const a = source([note]);
  const unregister = register(f.actions, a, { provider_id: "notes-a", project_id: "a" });
  assert.deepEqual(ids(await ask(f, owner("a"), "Indexed", { scope: "project" })), ["note"]);

  const held = holdNextProjectListing(t, f.actions, "a");
  try {
    a.notes.set("note", { ...note, body: "new", version: 2 });
    f.search.markChanged("notes-a", "a");
    t.mock.timers.tick(5);
    await waitForBackground(() => held.arrived);
    unregister();
    f.search.markRegistration("notes-a", "a");
    t.mock.timers.tick(5);
    // Let unregister cleanup contend with the held response, then let the late response settle before inspecting the index.
    await setImmediate();
  } finally { held.release.resolve(); }
  await setImmediate();
  assert.deepEqual(f.index.sources(), []);
  assert.deepEqual(indexedDocuments(f.index, "a"), []);
});

test("BRC-04 · an older directory preserves newly registered sources and a re-registered key", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  const note = (id: string, version: number): Note => ({ id, title: "Indexed", body: `revision ${version}`, version });
  const a = source([note("a", 1)]);
  register(f.actions, a, { provider_id: "notes-a", project_id: "a" });
  const cProvider = { provider_id: "notes-c", project_id: "a", plugin_id: "notes-c" };
  const cActions = { entries: "replaced.search.entries", reader: "replaced.subject.read" };
  const unregisterC = register(f.actions, source([note("c", 1)]), cProvider, cActions);
  assert.deepEqual(ids(await ask(f, owner("a"), "Indexed", { scope: "project" })), ["a", "c"]);
  const cKey = f.index.sources().find(row => row.provider_id === "notes-c")?.source_key;
  assert.ok(cKey);

  f.tick(60_001);
  a.notes.set("a", note("a", 2));
  f.search.markChanged("notes-a", "a");
  const held = holdNextProjectListing(t, f.actions, "a");
  const earlier = ask(f, owner("a"), "Indexed", { scope: "project", plugins: ["notes"] });
  try {
    await waitForBackground(() => held.arrived);
    a.availability = { available: false, code: "actions.plugin_disabled", reason: "disabled" };
    f.search.markRegistration("notes-a", "a");
    unregisterC();
    f.search.markRegistration("notes-c", "a");
    t.mock.timers.tick(5);
    await setImmediate();

    register(f.actions, source([note("b", 1)]), { provider_id: "notes-b", project_id: "a", plugin_id: "notes-b" },
      { entries: "newnotes.search.entries", reader: "newnotes.subject.read" });
    f.search.markRegistration("notes-b", "a");
    register(f.actions, source([note("c", 2)]), cProvider, cActions);
    f.search.markRegistration("notes-c", "a");
    assert.deepEqual(ids(await ask(f, owner("a"), "Indexed", { scope: "project", plugins: ["notes-b", "notes-c"] })), ["b", "c"]);
    assert.equal(f.index.document(cKey, "note", "c")?.revision, "2");
  } finally { held.release.resolve(); }
  await earlier;
  await setImmediate();
  assert.deepEqual(indexedDocuments(f.index, "a").map(row => [row.object_id, row.revision]).sort(), [["b", "1"], ["c", "2"]]);
  assert.equal(f.index.document(cKey, "note", "c")?.revision, "2");
});

test("BRC-04 · a background window replaces an older foreground listing before any new query", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = await fixture(t);
  const note = (version: number): Note => ({ id: "note", title: "Indexed", body: `revision ${version}`, version });
  const a = source([note(1)]), b = source([note(1)]);
  register(f.actions, a, { provider_id: "notes-a", project_id: "a" });
  register(f.actions, b, { provider_id: "notes-b", project_id: "b" });
  for (const project of ["a", "b"]) assert.deepEqual(ids(await ask(f, owner(project), "Indexed", { scope: "project" })), ["note"]);
  const revision = (project: string) => indexedDocuments(f.index, project)[0]?.revision;

  f.tick(60_001);
  a.notes.set("note", note(2));
  f.search.markChanged("notes-a", "a");
  const held = holdNextProjectListing(t, f.actions, "a");
  const earlier = ask(f, owner("a"), "Indexed", { scope: "project" });
  try {
    await waitForBackground(() => held.arrived);
    b.notes.set("note", note(2));
    f.search.markChanged("notes-b", "b");
    t.mock.timers.tick(4);
    a.notes.set("note", note(3));
    f.search.markChanged("notes-a", "a");
    t.mock.timers.tick(1);
    await waitForBackground(() => revision("b") === "2");
    assert.equal(revision("a"), "1");
  } finally { held.release.resolve(); }
  await earlier;
  t.mock.timers.tick(4);
  await setImmediate();
  assert.equal(revision("a"), "3");
  assert.equal(a.lists, 3, "the previous foreground listing is followed by one read for the new notice");
});

test("BRC-04 · a search that waits behind an older listing does not list a source by what it was before it was registered again", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const errors: unknown[] = [], f = await fixture(t, { onError: (error, where) => errors.push([where, (error as ActionError).code]) });
  const note = (version: number): Note => ({ id: "note", title: "Indexed", body: `revision ${version}`, version }), a = source([note(1)]);
  const unregister = register(f.actions, a, { provider_id: "notes-a", project_id: "a" });
  assert.deepEqual(ids(await ask(f, owner("a"), "Indexed", { scope: "project" })), ["note"]);

  const held = holdNextProjectListing(t, f.actions, "a");
  a.notes.set("note", note(2));
  f.search.markChanged("notes-a", "a");
  t.mock.timers.tick(5);
  await waitForBackground(() => held.arrived);
  a.notes.set("note", note(3));
  f.search.markChanged("notes-a", "a");
  const asked = f.search.refresh({ client: f.actions, caller: owner("a") }, { scope: "project" });
  for (let turn = 0; turn < 20; turn++) await setImmediate();

  // The same source again, upgraded: it now lists a second kind.
  unregister();
  const upgraded = defineSearchEntriesAction(entries.capability_id, [...kinds, { kind: "clip", title: "摘录", surface: "notes" }], "笔记", ["notes:read"]);
  f.actions.registerProvider({ provider: { title: "笔记插件", kind: "plugin", plugin_id: "notes", provider_id: "notes-a", project_id: "a" }, definitions: [upgraded],
    handlers: [bindSearchEntriesHandler(upgraded, () => ["note", "clip"].map((kind): SearchEntry => ({ subject: { kind, id: kind }, revision: "4", title: "Indexed", summary: "", updated_at: null, content: "summary", open: null })))] });
  f.search.markRegistration("notes-a", "a");
  t.mock.timers.tick(5);
  held.release.resolve();
  await asked;
  await waitForBackground(() => indexedDocuments(f.index, "a").some(row => row.kind === "clip") || errors.length > 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(indexedDocuments(f.index, "a").map(row => [row.kind, row.revision]).sort(), [["clip", "4"], ["note", "4"]]);
  assert.deepEqual(f.index.sources().map(row => [row.state, row.error]), [["ready", null]]);
});

test("RAC-129-SEARCH: close during a held listing preserves the old index and clock receiver, while another service remains independent", async t => {
  const pack = shippedPagePack("workbench", "en");
  t.after(installTextForTest({ locale: "en", packs: [pack] }));
  let first: SearchService | undefined;
  const a = await fixture(t, { clock(this: unknown) { assert.equal(this, first); return 1_000_000; } });
  first = a.search;
  const b = await fixture(t);
  const notes = source([{ id: "kept", title: "原有内容", body: "保留", version: 1 }]);
  register(a.actions, notes, { provider_id: "notes-a", project_id: "a" });
  register(b.actions, source([{ id: "other", title: "另一实例", body: "保留", version: 1 }]), { provider_id: "notes-a", project_id: "a" });
  assert.deepEqual(ids(await ask(a, owner("a"), "保留")), ["kept"]);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  notes.hold = release.promise;
  notes.onList = () => entered.resolve();
  notes.notes.set("new", { id: "new", title: "新内容", body: "保留", version: 1 });
  a.search.markRegistration("notes-a", "a");
  const pending = ask(a, owner("a"), "保留");
  await entered.promise;
  const closed = a.search.close();
  release.resolve();
  const answer = await pending;
  await closed;
  assert.deepEqual(ids(answer), ["kept"], "the newly listed body cannot be indexed after close; the previous body stays");
  assert.equal(answer.status, "partial");
  assert.equal(answer.sources[0]!.reason, pack.messages["workbench.global-search.search-unavailable-right-now-try-again-shortly"]);
  assert.deepEqual(ids(await ask(b, owner("a"), "保留")), ["other"]);
});

test("a source that has never indexed and fails is reported, not hidden", async t => {
  const f = await fixture(t);
  const notes = source([{ id: "x", title: "x", body: "x", version: 1 }]);
  notes.fail = true;
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  const response = await ask(f, owner("a"), "x");
  assert.equal(response.status, "partial");
  assert.equal(response.sources[0]!.state, "failed");
});

test("disable, re-enable and uninstall follow the plugin's lifecycle", async t => {
  const f = await fixture(t);
  const notes = source([{ id: "n", title: "停用测试", body: "灵光一闪", version: 1 }]);
  const dispose = register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  assert.deepEqual(ids(await ask(f, owner("a"), "灵光")), ["n"]);
  notes.availability = { available: false, code: "actions.plugin_disabled", reason: "此项目未启用该插件" };
  const disabled = await ask(f, owner("a"), "灵光");
  assert.deepEqual(ids(disabled), []);
  assert.equal(disabled.sources[0]!.state, "disabled");
  notes.availability = { available: true };
  assert.deepEqual(ids(await ask(f, owner("a"), "灵光")), ["n"]);
  dispose();
  f.search.markChanged("notes-a", "a");
  const gone = await ask(f, owner("a"), "灵光");
  assert.equal(gone.status, "empty_scope");
  // Reinstalled later, nothing stale comes back with it.
  notes.notes.clear();
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  // The Host announces every registration, as it does for every settled command.
  f.search.markChanged("notes-a", "a");
  assert.deepEqual(ids(await ask(f, owner("a"), "灵光")), []);
});

test("RAC-2370 restart keeps the index; a missing, corrupt or wrong-version cache rebuilds the same results", async t => {
  const f = await fixture(t);
  const notes = source(Array.from({ length: 1200 }, (_, index) => ({ id: `n${index}`, title: `记录 ${index}`, body: index % 100 === 0 ? `关键词 甲乙丙 ${index}` : `普通内容 ${index}`, version: 1 })));
  register(f.actions, notes, { provider_id: "notes-a", project_id: "a" });
  const before = ids(await ask(f, owner("a"), "甲乙丙", { limit: 50 }));
  assert.equal(before.length, 12);
  assert.ok(notes.lists >= 3, "more than one page was listed");
  await f.reopen();
  const reads = notes.reads;
  assert.deepEqual(ids(await ask(f, owner("a"), "甲乙丙", { limit: 50 })), before);
  assert.equal(notes.reads, reads, "an unchanged collection is not read again after restart");
  await f.reopen("remove");
  assert.deepEqual(ids(await ask(f, owner("a"), "甲乙丙", { limit: 50 })), before);
  await f.reopen("corrupt");
  assert.deepEqual(ids(await ask(f, owner("a"), "甲乙丙", { limit: 50 })), before);
  await f.reopen("version");
  assert.deepEqual(ids(await ask(f, owner("a"), "甲乙丙", { limit: 50 })), before);
  const current = new DatabaseSync(homeSqlitePath(f.home, "search"), { readOnly: true });
  try {
    assert.equal(current.prepare("SELECT value FROM search_meta WHERE key = 'schema'").get()!.value, "1");
    assert.equal(current.prepare("PRAGMA integrity_check").get()!.integrity_check, "ok");
    assert.deepEqual(current.prepare("PRAGMA foreign_key_check").all(), []);
  } finally { current.close(); }
  const rebuilt = await f.search.rebuild({ client: f.actions, caller: owner("a") }, { scope: "project" });
  assert.equal(rebuilt.cleared, 1200);
  assert.deepEqual(ids(await ask(f, owner("a"), "甲乙丙", { limit: 50 })), before);
});

test("SLIM-20-L1-cursor search continuations bind the original caller and query", async t => {
  const f = await fixture(t);
  register(f.actions, source(Array.from({ length: 7 }, (_, index) => ({ id: `p${index}`, title: `分页 ${index}`, body: "同样的词", version: 1 }))), { provider_id: "notes-a", project_id: "a" });
  const one = await ask(f, owner("a"), "同样", { limit: 3 });
  assert.ok(one.next_cursor);
  await assert.rejects(ask(f, { ...owner("a"), actor_id: "second-person" }, "同样", { cursor: one.next_cursor }), { code: "actions.input_invalid" });
  await assert.rejects(ask(f, owner("a"), "同样", { cursor: one.next_cursor + "x" }), { code: "actions.input_invalid" });
  const two = await ask(f, owner("a"), "同样", { limit: 3, cursor: one.next_cursor });
  const three = await ask(f, owner("a"), "同样", { limit: 3, cursor: two.next_cursor });
  assert.equal(three.next_cursor, null);
  assert.equal(new Set([...one.hits, ...two.hits, ...three.hits].map(hit => hit.subject.id)).size, 7);
  await assert.rejects(ask(f, owner("a"), "别的词", { cursor: one.next_cursor }), (error: { code?: string }) => error.code === "actions.input_invalid");
});

// Decision 19 (specs/archive/repository-anti-corruption): searching an owner's data at query time had no producer in the product and was removed
// with `defineSearchQueryAction`. What it declared is no longer a search source. The fixture below is what that helper produced on main
// (canonical schemas, wording and audiences included), so these tests fail against the code that still honored it.
const subjectSchema = { type: "object", properties: { kind: { type: "string", minLength: 1 }, id: { type: "string", minLength: 1 } }, required: ["kind", "id"] };
const retiredToken = { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-zA-Z0-9_-]+$" };
const retiredOpen = { anyOf: [{ type: "null" }, { type: "object", properties: { surface: retiredToken, id: { type: "string", minLength: 1 } }, required: ["surface", "id"] }] };
const retiredHit = { type: "object", properties: { subject: subjectSchema, revision: { type: "string", minLength: 1, maxLength: 200 }, title: { type: "string", maxLength: 1000 }, snippet: { type: "string", maxLength: 1000 },
  updated_at: { type: ["string", "null"] }, open: retiredOpen }, required: ["subject", "revision", "title", "snippet", "updated_at", "open"] };
const retiredQuery = { capability_id: "memos.search.query", operation: "query" as const, action: {
  title: "备忘按需", description: "在备忘按需的原数据中按需搜索；结果不写入系统索引。", kind: "query" as const, effect: "read" as const, scope: "home" as const, scheduling: "concurrent" as const,
  audiences: ["user", "agent", "workflow", "mcp", "plugin"] as ActionAudience[], permissions: ["memos:read"], subject_kinds: ["memo"], search_source: { kinds: personalKinds },
  input_type: "molis.search.query.request.v1", output_type: "molis.search.query.hits.v1",
  input_schema: { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 200 }, limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["query", "limit"] },
  output_schema: { type: "object", properties: { hits: { type: "array", maxItems: 50, items: retiredHit } }, required: ["hits"] } } };

test("a declaration of the retired on-demand source protocol is refused, and cannot be registered", async t => {
  const f = await fixture(t);
  assert.match(inspectActionDeclarations([retiredQuery], undefined).join(), /search source protocol/, "the old declaration no longer passes as a source");
  assert.throws(() => f.actions.registerProvider({ provider: { provider_id: "memos", plugin_id: "memos", title: "备忘插件", kind: "plugin" }, definitions: [retiredQuery],
    handlers: [{ capability_id: retiredQuery.capability_id, handle: () => ({ hits: [] }) }] }), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "actions.definition_invalid");
    assert.equal(error.text_key, "common.error.invalid");
    assert.ok(Array.isArray(error.cause) && error.cause.some(problem => /search source protocol/u.test(problem)));
    return true;
  });
});

test("an action shaped like the retired query source is an ordinary action: the search lists the owner's entries and never calls it", async t => {
  const f = await fixture(t);
  const { search_source: _dropped, ...ordinary } = retiredQuery.action;
  let asked = 0;
  f.actions.registerProvider({ provider: { provider_id: "memos", plugin_id: "memos", title: "备忘插件", kind: "plugin" }, definitions: [personalEntries, { ...retiredQuery, action: ordinary }],
    handlers: [
      bindSearchEntriesHandler(personalEntries, () => [{ subject: { kind: "memo", id: "listed" }, revision: "1", title: "备忘", summary: "列出的备忘正文", updated_at: null, content: "summary" as const, open: null }]),
      { capability_id: retiredQuery.capability_id, handle: () => { asked += 1; return { hits: [{ subject: { kind: "memo", id: "live" }, revision: "1", title: "按需", snippet: "只在查询时出现的正文", updated_at: null, open: null }] }; } },
    ] });
  const response = await ask(f, owner(null), "备忘正文");
  assert.deepEqual([ids(response), asked], [["listed"], 0], "only what the owner lists is searched");
  assert.deepEqual(ids(await ask(f, owner(null), "查询时")), [], "nothing is searched in the owner's data at query time");
  assert.equal(asked, 0);
});

test("the Host's search actions are well-formed directory entries", () => {
  assert.deepEqual(inspectActionDeclarations(Object.values(searchActions), undefined), []);
  assert.equal(SEARCH_PROVIDER_ID, "system.search");
});

// RAC-2673: a reader the caller may not use (any more) is left out of the query, told by the refusal's kind (its own, or the platform table's
// for a platform code) whatever its code, whether the asynchronous re-check or the synchronous tail finds it.
// RAC-2674: anything else a reader's check throws still ends the query; the MCP grant check's code without its kind is not a refusal.
const readerRefusing = (where: "validate_authority" | "assert_authority_current", thrown: Error): ActionCallContext => {
  const check = (reference?: { capability_id: string }) => { if (reference?.capability_id === reader.capability_id) throw thrown; };
  return where === "validate_authority" ? { ...owner("a"), validate_authority: async reference => check(reference) }
    : { ...owner("a"), assert_authority_current: reference => check(reference) };
};
for (const where of ["validate_authority", "assert_authority_current"] as const) {
  test(`RAC-2673 a reader refused by its kind is left out of the query, whatever its code (${where})`, async t => {
    const f = await fixture(t);
    register(f.actions, source([{ id: "a1", title: "A 项目合同", body: "甲方付款条款", version: 1 }]), { provider_id: "notes", project_id: "a" });
    assert.deepEqual(ids(await ask(f, owner("a"), "合同")), ["a1"], "with its reader the caller finds it");
    for (const refusal of [new ActionError("fixture.reader_withheld", "不再交给这个调用者", { text_key: "", kind: "forbidden" }), new ActionError("actions.forbidden", "没有读取权限", { text_key: "" }),
      new ActionError("mcp.action_revoked", "此客户端的能力授权已撤销", { text_key: "", kind: "forbidden" })]) {
      assert.deepEqual(ids(await ask(f, readerRefusing(where, refusal), "合同")), [], `${refusal.code}: the reader is left out, and with it what only it would show`);
    }
  });
  test(`RAC-2674 any other failure of a reader's check still ends the query, the grant check's code without its kind included (${where})`, async t => {
    const f = await fixture(t);
    register(f.actions, source([{ id: "a1", title: "A 项目合同", body: "甲方付款条款", version: 1 }]), { provider_id: "notes", project_id: "a" });
    assert.deepEqual(ids(await ask(f, owner("a"), "合同")), ["a1"]);
    for (const failure of [new ActionError("fixture.reader_broken", "读取器坏了", { text_key: "", kind: "invalid" }), new ActionError("mcp.action_revoked", "此客户端的能力授权已撤销", { text_key: "" }), new Error("读取器坏了")]) {
      await assert.rejects(ask(f, readerRefusing(where, failure), "合同"), (error: unknown) => error === failure,
        `${failure instanceof ActionError ? failure.code : "a plain Error"}: not a refusal, so the query fails as before`);
    }
  });
}

// RAC-2715: a reader discarded because its check is refused leaves exactly one trace through the package's own onError: its plugin id
// in `where` and the error's code — never the error's message, the query or any content. Both discard sites are driven — the
// asynchronous re-check and the synchronous tail — and both halves of the identifier: a plugin id, or the provider id when a provider
// has none. The discarding itself is unchanged.
for (const where of ["validate_authority", "assert_authority_current"] as const) {
  test(`RAC-2715 a discarded reader leaves one record with its plugin id and code, and nothing of its message or the query (${where})`, async t => {
    for (const scenario of [
      { label: "a provider with its own plugin id", plugin_id: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c" as string | undefined, expected: "search.reader:3fa81c26-b3c3-4aa7-acca-772ed57b1d6c" },
      { label: "a provider without one", plugin_id: undefined as string | undefined, expected: "search.reader:notes" },
    ]) {
      const records: Array<{ error: unknown; where: string }> = [];
      const f = await fixture(t, { onError: (error, where) => { records.push({ error, where }); } });
      register(f.actions, source([{ id: "a1", title: "A 项目合同", body: "甲方付款条款", version: 1 }]),
        { provider_id: "notes", project_id: "a", plugin_id: scenario.plugin_id });
      register(f.actions, source([{ id: "b1", title: "B 项目合同", body: "乙方付款条款", version: 1 }]), { provider_id: "memos", project_id: "a", plugin_id: "memos" },
        { entries: "memos.search.entries", reader: "memos.subject.read" });
      const response = await ask(f, readerRefusing(where, new ActionError("fixture.reader_withheld", "不再交给这个调用者", { text_key: "", kind: "forbidden" })), "合同");
      assert.deepEqual(ids(response), ["b1"], `${scenario.label}: the refused reader is left out; the other reader's result still comes back`);
      assert.equal(records.length, 1, `${scenario.label}: exactly one record for the one discarded reader`);
      const record = records[0]!;
      assert.equal(record.where, scenario.expected, `${scenario.label}: where is the plugin id, or the provider id when it has none`);
      assert.ok(record.error instanceof ActionError, "the record carries the error's code");
      assert.equal((record.error as ActionError).code, "fixture.reader_withheld");
      assert.equal((record.error as ActionError).message, "", "the error's message is not recorded");
      assert.doesNotMatch(JSON.stringify(records), /不再交给这个调用者|合同/, "nothing of the message or the query reaches the outlet");
    }
  });
}

// RAC-2737: only the code comes from the source. Even the words are fixed so a reader cannot send data to the outlet through them.
test("RAC-2737 a discarded reader's record carries the code only, never the details or cause it was refused with", async t => {
  const records: Array<{ error: unknown; where: string }> = [];
  const f = await fixture(t, { onError: (error, where) => { records.push({ error, where }); } });
  register(f.actions, source([{ id: "a1", title: "A 项目合同", body: "甲方付款条款", version: 1 }]),
    { provider_id: "notes", project_id: "a", plugin_id: "3fa81c26-b3c3-4aa7-acca-772ed57b1d6c" });
  const original = new ActionError("fixture.reader_withheld", "不再交给这个调用者",
    { kind: "forbidden", details: { ids: ["a1"] }, cause: new Error("the notes store broke"),
      text_key: "fixture.error.private", text_args: { query: "合同" } });
  await ask(f, readerRefusing("validate_authority", original), "合同");
  assert.equal(records.length, 1, "one trace for the one discarded reader");
  const record = records[0]!;
  assert.ok(record.error instanceof ActionError, "the record carries the error's code");
  assert.equal(record.error.code, "fixture.reader_withheld");
  assert.equal(record.error.message, "");
  assert.equal(record.error.text_key, "common.error.forbidden");
  assert.deepEqual(Object.getOwnPropertyNames(record.error).sort(), ["code", "message", "name", "stack", "text_key"],
    "no details, cause, kind or arguments from the refusal");
  assert.equal("details" in record.error, false, "the refusal's details are not carried");
  assert.equal("cause" in record.error, false, "the refusal's cause is not carried");
});

test("D0244-02 indexed catalogs omit unavailable, failed and foreign sources and withhold body without the reader", async t => {
  const f = await fixture(t), notes = source([{ id: "n1", title: "试用资料", body: "private indexed body", version: 1 }]);
  register(f.actions, notes, { provider_id: "notes", project_id: "a" });
  const caller = owner("a"), access = { client: f.actions, caller };
  await ask(f, caller, "试用");
  const full = await f.search.indexedCatalog(access), metadata = full.catalog("a").entries[0]!;
  assert.ok(metadata); assert.equal("content" in metadata, false, "catalog metadata never loads bodies");
  assert.equal(full.document(metadata.source_key, metadata.kind, metadata.object_id)?.content, "private indexed body");
  assert.deepEqual(full.catalog("b").entries, []);
  const listingOnly = { ...caller, allowed_actions: [{ capability_id: entries.capability_id, provider_id: "notes" }] };
  const limited = await f.search.indexedCatalog({ client: f.actions, caller: listingOnly });
  const withheld = limited.catalog("a").entries[0]!;
  assert.equal(withheld.has_content, false); assert.equal(withheld.content_chars, 0); assert.equal(withheld.content_policy, "summary");
  assert.equal(limited.document(withheld.source_key, withheld.kind, withheld.object_id), null, "a metadata grant never grants body access");
  notes.availability = { available: false, code: "actions.plugin_disabled", reason: "disabled" };
  assert.deepEqual((await f.search.indexedCatalog(access)).catalog("a").entries, [], "stale indexed bytes are never catalog material");
  notes.availability = { available: true }; notes.fail = true;
  f.search.markChanged("notes", "a"); await ask(f, caller, "试用");
  assert.deepEqual((await f.search.indexedCatalog(access)).catalog("a").entries, [], "failed catch-up does not give stale content to a model");
});

for (const scope of ["project", "home"] as const) test(`D0244-03 ${scope} indexed catalog authority is not restored by a later provider registration`, async t => {
  const f = await fixture(t), notes = source([{ id: "n1", title: "试用资料", body: "body", version: 1 }]);
  register(f.actions, notes, { provider_id: "notes", ...(scope === "project" ? { project_id: "a" } : {}) });
  await ask(f, owner("a"), "试用");
  const snapshot = await f.search.indexedCatalog({ client: f.actions, caller: owner("a") });
  snapshot.assertCurrent(); f.search.markRegistration("notes", scope === "project" ? "a" : null);
  assert.throws(() => snapshot.assertCurrent(), { code: "actions.forbidden" });
  assert.throws(() => snapshot.catalog("a"), { code: "actions.forbidden" });
  const fresh = await f.search.indexedCatalog({ client: f.actions, caller: owner("a") }); fresh.assertCurrent();
});

test("T405-FULL-08 closing search waits for knowledge's real Catalog borrow and stops catch-up after its owner context returns", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "reach-knowledge-close-"));
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  let host: MolisWorkLocalHost | undefined, served: TestHostServer | undefined;
  let withCatalog!: ReturnType<MolisWorkLocalHost["configurePersonalPlanning"]>;
  let heldProject: string | undefined, armed = false, closingStarted = false, lateCatchUps = 0;
  t.after(async () => {
    resume.resolve(); t.mock.timers.reset();
    await served?.close();
    await host?.close();
    await rm(home, { recursive: true, force: true });
  });
  const policy = projectActionAvailability((settings, operation) => withCatalog(settings, operation), home);
  const snapshotForDiscovery = policy.snapshotForDiscovery;
  policy.snapshotForDiscovery = async caller => {
    if (armed && caller.project_id === heldProject) {
      armed = false;
      await withCatalog({ homeDirectory: home }, async catalog => {
        assert.equal(catalog.getProject(heldProject!).project_id, heldProject);
        entered.resolve(); await resume.promise;
      });
    }
    return snapshotForDiscovery(caller);
  };
  host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, actionAvailability: policy });
  withCatalog = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  served = await serveTestHost(null, { home, host });
  const project = await served.createProject("Knowledge close");
  await host.withProject(project.reference, () => undefined);
  heldProject = project.project_id;
  const search = host.search!;
  const query = search.service.query.bind(search.service);
  search.service.query = (...args) => { if (closingStarted) lateCatchUps++; return query(...args); };
  // The Host later awaits this same close, so the test never closes its actual stores twice.
  const closeSearch = search.close.bind(search);
  let searchClosing: Promise<void> | undefined;
  search.close = () => searchClosing ??= closeSearch();
  const root = join(home, "agent-runtime"), lock = join(root, ".molis-runtime-owner.db");
  const inode = statSync(lock).ino;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  armed = true;
  search.changed("e09bb1cc-e709-492a-a1f8-b27ed89514c8", project.project_id);
  t.mock.timers.tick(2_000);
  await entered.promise;
  t.mock.timers.reset();
  closingStarted = true;
  let searchReturned = false;
  const closing = search.close();
  void closing.then(() => { searchReturned = true; }, () => { searchReturned = true; });
  // With ownerContext suspended, there is no sync or organizer work: an early close would already have returned.
  await setImmediate();
  assert.equal(searchReturned, false, "search cannot finish while its started knowledge preparation still borrows the Catalog");
  assert.throws(() => acquireStorageOwner(root), { code: "storage.owner.busy" });
  resume.resolve();
  await closing;
  assert.equal(lateCatchUps, 0, "a context that returns after close starts must not start another search catch-up");
  await served.close();
  await host.close();
  const nextOwner = acquireStorageOwner(root);
  try { assert.equal(statSync(lock).ino, inode, "actual shutdown returns the original owner inode for reuse"); }
  finally { nextOwner.release(); }
});

test("SLIM-20-L1s a keyset continuation reads only its page of bodies and survives removal of the boundary document", async t => {
  const f = await fixture(t), sources = [{ source_key: "docs", readable_kinds: ["note"] }];
  const marker = "雪", length = 20;
  f.index.upsert(Array.from({ length: 80 }, (_, index) => ({ source_key: "docs", project_id: "a", object_id: String(index), kind: "note",
    revision: "1", title: "same", summary: "", content: "stock " + marker.repeat(length), content_policy: "context", updated_at: null, open: null })));
  const prepare = DatabaseSync.prototype.prepare;
  let rankings = 0;
  t.mock.method(DatabaseSync.prototype, "prepare", function(this: DatabaseSync, sql: string) {
    const statement = prepare.call(this, sql);
    if (/bm25\(/iu.test(sql)) {
      const run = statement.run.bind(statement);
      t.mock.method(statement, "run", (...args: Parameters<typeof run>) => { rankings++; return run(...args); });
    }
    return statement;
  });
  const normalize = String.prototype.normalize;
  let folded = 0;
  t.mock.method(String.prototype, "normalize", function(this: string, form?: string) {
    if (String(this) === marker) folded++;
    return normalize.call(this, form);
  });
  const search = (cursor?: string | null) => f.index.search({ query: "stock", limit: 3, sources, cursor });
  const first = search();
  assert.deepEqual(first.matches.map(row => row.object_id), ["0", "1", "2"]);
  assert.ok(first.next_cursor);
  assert.ok(folded === length * 3, "only the three returned bodies are normalized");
  assert.ok(f.index.search({ query: "stock ".repeat(2000), limit: 2, sources }).next_cursor);
  assert.equal(rankings, 2);
  f.index.remove("docs", [{ kind: "note", object_id: "2" }]);
  folded = 0;
  assert.deepEqual(search(first.next_cursor).matches.map(row => row.object_id), ["3", "4", "5"]);
  assert.equal(folded, length * 3);
  assert.equal(rankings, 2, "interleaving another query must not recompute FTS relevance on continuation");
});

test("a background refresh that lost its project while getting its caller never discovers providers", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  let active = true, hold = false, finished: Promise<void> | undefined;
  const f = await fixture(t, {
    canBackgroundRefresh: () => active,
    background: run => finished = run(),
    beforeIndexer: async () => { if (hold) { entered.resolve(); await resume.promise; } },
  });
  const notes = source([{ id: "first", title: "first", body: "existing text", version: 1 }]);
  register(f.actions, notes, { provider_id: "notes", project_id: "a" });
  assert.deepEqual(ids(await ask(f, owner("a"), "existing", { scope: "project" })), ["first"]);
  const discovery = t.mock.method(f.actions, "discover");
  hold = true;
  f.search.markChanged("notes", "a");
  t.mock.timers.tick(5);
  await entered.promise;
  active = false;
  resume.resolve();
  await finished;
  assert.equal(discovery.mock.callCount(), 0);
  assert.equal(notes.lists, 1);
  active = true;
  f.search.markChanged("notes", "a");
  t.mock.timers.tick(5);
  await finished;
  assert.equal(discovery.mock.callCount(), 1);
});

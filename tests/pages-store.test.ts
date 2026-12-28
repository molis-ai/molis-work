import { requestsOver } from "./fixtures/plugin-requests.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { ActionError, objectLink, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { InvalidateTarget, Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { ownPartitionStores, readPresentationOverview } from "@molis-ai/molis-work-plugin-sdk";
import { presentationFormFields, presentationOverviewProblems, validatePresentationDeclaration } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import type { PagesBody } from "@molis-ai/molis-work-plugin-pages/contract";
import { DatabaseSync } from "node:sqlite";
import { createPagesActionHandlers, createPagesSyncContent, PAGES_ACTIONS, PAGES_DATABASE, pagesActions, pagesManifest, PagesStore, type PreparedPagesImport, PAGES_PLUGIN_ID } from "@molis-ai/molis-work-plugin-pages";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { openPagesStore, partitionLibraryFile } from "./fixtures/plugin-home-stores.js";
import { openPagesStore as openSyncPagesStore } from "./fixtures/plugin-sync-stores.js";
import { pageText } from "./fixtures/page-text.js";
import { servePages } from "./fixtures/pages-runtime.js";

const body = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

test("113-6 Pages sends only the committed document or discussion, including across retries and a failed import", async t => {
  const pages = await servePages(t, { completeText: async () => "Generated document body" });
  await pages.http("");
  const database = new DatabaseSync(partitionLibraryFile(pages.home, pages.project.project_id, PAGES_PLUGIN_ID));
  t.after(() => database.close());
  const bus = pluginPagesFor(pages.home).events, invalidate = bus.invalidate;
  const observed: Array<{ target: InvalidateTarget; documents: number; threads: number }> = [];
  const count = (table: "pages" | "page_comments") => Number(database.prepare("SELECT COUNT(*) AS n FROM " + table).get()!.n);
  t.mock.method(bus, "invalidate", (...args: Parameters<typeof invalidate>) => {
    const [owner, raw] = args, target = raw as InvalidateTarget | undefined;
    if (owner.plugin_uuid === PAGES_PLUGIN_ID && owner.partition_id === pages.project.project_id && target?.topics?.length !== 0) {
      observed.push({ target: target ?? {}, documents: count("pages"), threads: count("page_comments") });
    }
    return invalidate.apply(bus, args);
  });
  const request = { request_id: randomUUID(), request_hash: "two-documents", documents: [{ title: "A", body: body("a") }, { title: "B", body: body("b") }] };
  database.exec("CREATE TRIGGER reject_import BEFORE INSERT ON idempotency_records BEGIN SELECT RAISE(ABORT, 'fixture receipt failure'); END");
  await assert.rejects(pages.bound.invoke(pagesActions.importDocuments, request), /fixture receipt failure/u);
  assert.deepEqual([count("pages"), observed], [0, []], "the receipt rolled both rows back before a reader could be notified");
  database.exec("DROP TRIGGER reject_import");
  const { documents } = await pages.bound.invoke(pagesActions.importDocuments, request);
  const subjects = documents.map(({ id }) => ({ kind: "pages_document", id }));
  assert.deepEqual(observed.splice(0), [{ target: { topics: ["self", "search", "home"], subjects }, documents: 2, threads: 0 }]);
  await pages.bound.invoke(pagesActions.importDocuments, request);
  const first = documents[0]!;
  const unchanged = await pages.bound.invoke(pagesActions.update, { id: first.id, title: first.title, body: { type: first.body.type, ...(first.body.room_checkpoint === undefined ? {} : { room_checkpoint: first.body.room_checkpoint }), ...(first.body.content === undefined ? {} : { content: [...first.body.content] }) }, read_version: first.version });
  assert.equal(unchanged.document.version, first.version);
  assert.equal(observed.length, 0, "neither a receipt replay nor an identical save invalidates the readers");

  const comment = { thread_id: "local-thread", request_id: "comment-once", body: "review", anchor: { kind: "document" } };
  await pages.http("/" + first.id + "/comments", comment);
  assert.deepEqual(observed.splice(0), [{ target: { topics: ["view:comments"], subjects: [subjects[0]] }, documents: 2, threads: 1 }]);
  await pages.http("/" + first.id + "/comments", comment);
  await assert.rejects(pages.client.invoke({ ...pages.caller, permissions: ["pages:read"] }, pagesActions.update, { id: first.id, title: "denied" }), { code: "actions.forbidden" });
  assert.equal((await pages.bound.invoke(pagesActions.get, { id: first.id })).document.title, first.title);
  assert.equal(observed.length, 0, "the duplicate comment and denied edit send no notice");

  const { folder } = await pages.bound.invoke(pagesActions.createFolder, { title: "Drafts" });
  const folderTarget = { topics: ["view:directory"], subjects: [{ kind: "pages_folder", id: folder.id }] };
  assert.deepEqual(observed.splice(0).map(change => change.target), [folderTarget]);
  await pages.bound.invoke(pagesActions.updateFolder, { id: folder.id, title: "Drafts" });
  assert.equal(observed.length, 0);
  await pages.bound.invoke(pagesActions.updateFolder, { id: folder.id, title: "Filed" });
  assert.deepEqual(observed.splice(0).map(change => change.target), [folderTarget]);
  await pages.bound.invoke(pagesActions.update, { id: first.id, folder_id: folder.id });
  const movedTarget = { topics: ["self", "search", "home"], subjects: [subjects[0]] };
  assert.deepEqual(observed.splice(0).map(change => change.target), [movedTarget]);
  await pages.bound.invoke(pagesActions.deleteFolder, { id: folder.id });
  assert.deepEqual(new Set(observed.splice(0).map(change => change.target)), new Set([movedTarget, folderTarget]));
  assert.equal((await pages.bound.invoke(pagesActions.get, { id: first.id })).document.folder_id, "");
  assert.equal((await pages.bound.invoke(pagesActions.get, { id: documents[1]!.id })).document.version, documents[1]!.version);

  const generate = { request_id: "draft-once", request_hash: "material", title: "Summary", instructions: "Summarize",
    inputs: [{ entry_plugin_uuid: builtinPluginUuid("inbox"), entry_id: "source", item_id: "source", revision: 1, title: "A", body: "Source material", url: null,
      source_label: "Test", captured_at: "2026-01-01T00:00:00Z", provenance: [] }] };
  const generated = await pages.bound.invoke(pagesActions.generate, generate);
  const receipt = { topics: ["self"], subjects: [{ kind: "pages_generation", id: generate.request_id }] };
  assert.deepEqual(observed.shift(), { target: receipt, documents: 2, threads: 1 });
  assert.deepEqual(new Set(observed.splice(0)), new Set([
    { target: { topics: ["self", "search", "home"], subjects: [{ kind: "pages_document", id: generated.document.id }] }, documents: 3, threads: 1 },
    { target: receipt, documents: 3, threads: 1 },
  ]));
  assert.equal((await pages.bound.invoke(pagesActions.generate, generate)).replayed, true);
  assert.equal(observed.length, 0);
  await pages.http("/" + first.id + "/delete", {});
  assert.deepEqual(observed.splice(0), [{ target: movedTarget, documents: 2, threads: 0 }]);
  assert.equal((await pages.request("/" + first.id + "/delete", {})).status, 404);
  assert.equal(observed.length, 0, "the missing document was not deleted twice");
});

test("113-6 Pages directory, folder, discussion and generation cursors outlive the last row of a page", async t => {
  const pages = await servePages(t);
  await pages.http("");
  const store = openPagesStore(pages.home, pages.project.project_id);
  const db = new DatabaseSync(partitionLibraryFile(pages.home, pages.project.project_id, PAGES_PLUGIN_ID));
  t.after(() => { db.close(); store.close(); });
  const ids = Array.from({ length: 54 }, (_, i) => store.create({ title: i % 2 ? "same" : "Same" }).id).sort();
  const starred = store.create({ title: "Last by name", starred: true });
  const day = "2026-01-01T12:00:00.000Z";
  db.prepare("UPDATE pages SET updated_at = ?").run(day);
  const first = await pages.http<Page<{ id: string }>>("");
  assert.deepEqual(first.items.map(row => row.id), [starred.id, ...ids.slice(0, 49)]);
  assert.ok(first.next_cursor);
  store.delete(first.items.at(-1)!.id);
  const rest = await pages.http<Page<{ id: string }>>("?" + new URLSearchParams({ cursor: first.next_cursor, page_size: "20" }));
  assert.equal(rest.next_cursor, null);
  assert.deepEqual(rest.items.map(row => row.id), ids.slice(49));

  const folders = ["X", "x", "X"].map(title => store.createFolder({ title }).id).sort();
  const folder = await pages.bound.invoke(pagesActions.folders, { page_size: 1 });
  assert.equal(folder.items[0]!.id, folders[0]);
  assert.ok(folder.next_cursor);
  store.deleteFolder(folders[0]!);
  assert.deepEqual((await pages.bound.invoke(pagesActions.folders, { cursor: folder.next_cursor })).items.map(row => row.id), folders.slice(1));

  for (const id of ["c", "a", "b"]) {
    store.comments.append({ page_id: starred.id, thread_id: id, request_id: id, body: id, anchor: { kind: "document" } });
    store.beginGeneration({ project_id: pages.project.project_id, request_id: id, request_hash: id, inputs: [], title: id, instructions: id,
      status: "running", document_id: null, error: null, updated_at: day });
  }
  store.comments.append({ page_id: ids[0]!, thread_id: "between", request_id: "elsewhere", body: "elsewhere", anchor: { kind: "document" } });
  db.prepare("UPDATE page_comments SET created_at = ?").run(day);
  db.prepare("UPDATE page_generations SET updated_at = ?").run(day);
  const comments = await pages.http<Page<{ thread_id: string }>>("/" + starred.id + "/comments?page_size=1");
  assert.equal(comments.items[0]!.thread_id, "a");
  assert.ok(comments.next_cursor);
  db.prepare("DELETE FROM page_comments WHERE page_id=? AND thread_id=?").run(starred.id, "a");
  const later = await pages.http<Page<{ thread_id: string }>>("/" + starred.id + "/comments?" + new URLSearchParams({ cursor: comments.next_cursor }));
  assert.deepEqual(later.items.map(row => row.thread_id), ["b", "c"]);
  assert.equal(later.next_cursor, null);
  const generations = await pages.bound.invoke(pagesActions.generations, { page_size: 1 });
  assert.equal(generations.items[0]!.request_id, "c");
  assert.ok(generations.next_cursor);
  db.prepare("DELETE FROM page_generations WHERE request_id=?").run("c");
  const older = await pages.bound.invoke(pagesActions.generations, { cursor: generations.next_cursor });
  assert.deepEqual(older.items.map(row => row.request_id), ["b", "a"]);
  assert.equal(older.next_cursor, null);
});

// W5-01-PAGES-STORE-01 (and the library half of W5-01-PAGES-09): the one declaration is the library in each partition (U2), and the narrow SQL port
// reads and writes through one store.
test("W5-01-PAGES-STORE-01 one Pages declaration and one SQL port under the partition's library", async t => {
  assert.equal(pagesManifest.databases?.partition, PAGES_DATABASE);
  const home = await mkdtemp(join(tmpdir(), "pages-store-"));
  const store = openPagesStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const stores = ownPartitionStores<PagesStore>(run => run(store));
  const page = await stores.write(current => current.create({ title: "Store port" }));
  assert.equal(stores.read(current => current.get(page.id)).title, "Store port");
  assert.deepEqual(stores.read(current => current.list()).map(item => item.id), [page.id]);
});

// W5-01-PAGES-STORE-02: one import is one unit; a receipt that cannot be written takes the documents with it.
test("W5-01-PAGES-STORE-02 an import or a copy that fails halfway leaves no document and no receipt", async t => {
  const home = await mkdtemp(join(tmpdir(), "pages-store-rollback-"));
  const store = openPagesStore(home, "a"), target = openPagesStore(home, "b"), db = new DatabaseSync(partitionLibraryFile(home, "a", PAGES_PLUGIN_ID));
  const targetDb = new DatabaseSync(partitionLibraryFile(home, "b", PAGES_PLUGIN_ID));
  t.after(async () => { db.close(); targetDb.close(); store.close(); target.close(); await rm(home, { recursive: true, force: true }); });
  const source = store.create({ title: "Source" });
  db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON idempotency_records WHEN NEW.idempotency_key = 'import-fail' BEGIN SELECT RAISE(ABORT, 'fixture receipt failure'); END");
  assert.throws(() => store.importDocuments({ request_id: "import-fail", request_hash: "h", documents: [{ title: "A", body: body("甲") }, { title: "B", body: body("乙") }] }),
    /fixture receipt failure/u);
  assert.deepEqual(store.list().map(item => item.id), [source.id], "neither imported document stayed");
  db.exec("DROP TRIGGER fail_receipt");
  // A copy into another partition is put there from the source's export: a put whose receipt fails leaves the target as it was.
  targetDb.exec("CREATE TRIGGER fail_copy BEFORE INSERT ON idempotency_records WHEN NEW.idempotency_key LIKE 'copy:%' BEGIN SELECT RAISE(ABORT, 'fixture copy failure'); END");
  const carried = store.exportRecord(source.id);
  assert.throws(() => target.putRecord(carried.record, "copy-fail"), /fixture copy failure/u);
  assert.deepEqual(target.list(), []);
  assert.deepEqual(store.list().map(item => item.id), [source.id], "the source is untouched");
  const receipts = targetDb.prepare("SELECT COUNT(*) AS n FROM idempotency_records").get() as { n: number };
  assert.equal(Number(receipts.n), 0);
});

test("an oversized merged body or malformed block leaves the current document readable", t => {
  const { store } = pagesOnHome(t);
  const text = (value: string) => ({ type: "doc" as const, content: [{ ...body(value).content[0]!, attrs: { id: "first" } }] });
  const { id, version } = store.create({ body: text("Before") });
  const read = { read_version: version, edited_blocks: ["first"] };
  const saved = store.update(id, { ...read, body: text("A".repeat(800_000)) });
  assert.throws(() => store.update(id, { ...read, body: text("B".repeat(800_000)) }), { code: "pages.body_too_large" });
  assert.deepEqual(store.get(id), saved);
  for (const node of [null, { type: "paragraph", content: [false] }]) {
    assert.throws(() => store.update(id, { body: { type: "doc", content: [node] } }), { code: "pages.invalid" });
    assert.deepEqual(store.get(id), saved);
  }
});

test("a move or its compensation keeps a new comment or reply even when the document version did not change", async t => {
  const home = await mkdtemp(join(tmpdir(), "pages-move-comments-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const source = openPagesStore(home, "source"), target = openPagesStore(home, "target");
  const { id, version } = source.create({ title: "调研纪要" });
  const first = { page_id: id, thread_id: "notes", request_id: "first", body: "原评论" };
  const reply = { ...first, request_id: "second", body: "移动中新增的回复" };
  const extra = { ...first, thread_id: "extra", request_id: "third", body: "目标空间的评论" };
  try {
    source.comments.append(first);
    const out = source.exportRecord(id);
    const broken = { ...out.record, comments: [JSON.stringify({ thread_id: first.thread_id })] };
    assert.throws(() => target.putRecord(broken, "broken", id), { code: "pages.invalid" });
    assert.deepEqual(target.list(), []);
    target.putRecord(out.record, "move", id);
    assert.equal(target.exportRecord(id).revision, out.revision);
    source.comments.append(reply);
    assert.equal(source.get(id).version, version);
    assert.throws(() => source.removeCarried(id, out.revision), { code: "pages.conflict" });
    assert.equal(target.removeCarried(id, out.revision), true, "the unchanged target can be compensated");
    const retry = source.exportRecord(id);
    target.putRecord(retry.record, "retry", id);
    target.comments.append(extra);
    assert.throws(() => target.removeCarried(id, retry.revision), { code: "pages.conflict" });
  } finally { source.close(); target.close(); }
  for (const project of ["source", "target"]) {
    const store = openPagesStore(home, project);
    try {
      assert.deepEqual(store.comments.get(id, first.thread_id).messages.map(message => message.body), [first.body, reply.body]);
      if (project === "target") assert.equal(store.comments.get(id, extra.thread_id).messages[0]!.body, extra.body);
    } finally { store.close(); }
  }
});

// W5-01-PAGES-STORE-03: the authority wait comes before the callback, so a refusal never enters the write.
test("W5-01-PAGES-STORE-03 a refused wait does not enter the write", async t => {
  const home = await mkdtemp(join(tmpdir(), "pages-store-refused-"));
  const store = openPagesStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const stores = ownPartitionStores<PagesStore>(run => run(store));
  let entered = false;
  await assert.rejects(stores.write(() => { entered = true; return 0; }, { before: async () => { throw new Error("refused"); } }), /refused/u);
  assert.equal(entered, false);
  assert.deepEqual(store.list(), []);
});

// W5-01-PAGES-STORE-04: the Runtime's own `database.transaction` is the same unit: the documents and their receipt commit together or not at all.
test("W5-01-PAGES-STORE-04 on the Runtime a failing import receipt rolls the imported documents back, and the same import works once the failure is gone", async t => {
  const pages = await servePages(t);
  // The partition's library is made the first time the plugin reads there (batch 107); the fixture's trigger goes into that one file.
  assert.deepEqual((await pages.http<{ items: unknown[] }>("")).items, []);
  const db = new DatabaseSync(partitionLibraryFile(pages.home, pages.project.project_id, PAGES_PLUGIN_ID));
  t.after(() => db.close());
  const files = [{ name: "甲.md", data: Buffer.from("# 甲\n\n正文甲").toString("base64") }, { name: "乙.md", data: Buffer.from("# 乙\n\n正文乙").toString("base64") }];
  const prepared = await pages.http<PreparedPagesImport>("/import/preview", { files });
  const request = { files, selected_keys: prepared.documents.map(document => document.key), request_id: randomUUID() };
  db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON idempotency_records BEGIN SELECT RAISE(ABORT, 'fixture receipt failure'); END");
  const refused = await pages.request("/import", request);
  assert.notEqual(refused.status, 200);
  assert.deepEqual((await pages.http<{ items: unknown[] }>("")).items, [], "no half-imported document is visible");
  db.exec("DROP TRIGGER fail_receipt");
  const imported = await pages.http<{ documents: Array<{ title: string }> }>("/import", request);
  assert.equal(imported.documents.length, 2);
  assert.equal((await pages.http<{ items: unknown[] }>("")).items.length, 2, "the retry of the same request id wrote each document once");
});

function openPagesSyncPair(t: { after(fn: () => void): void }, homeRoot: string) {
  const space = personalStorageSpace("https://auth.example", "work", "alice");
  const aHome = join(homeRoot, "a"), bHome = join(homeRoot, "b");
  ensureStorageSpace(aHome, space); ensureStorageSpace(bHome, space);
  const a = openSyncPagesStore(aHome, "project"), b = openSyncPagesStore(bHome, "project");
  const context = { spaceId: space.spaceId, authorize: () => {}, project: (id: string) => ({ title: id }), canUploadProject: () => true, hasArtifact: () => true, hasReference: () => true };
  t.after(() => { a.close(); b.close(); });
  return { a, b, source: a.replica(context), target: b.replica(context) };
}

test("F-pm3-12: Pages sync carries a document title of any length whole, and counts folder names by Unicode code points as the store does", async t => {
  const root = await mkdtemp(join(tmpdir(), "pages-sync-unicode-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const { a, b, source, target } = openPagesSyncPair(t, root);
  const folderTitle = "🟢".repeat(40);
  const pageTitle = "🟢".repeat(80);
  const longTitle = `长标题 ${"🟢".repeat(5000)} 结尾`;
  const folder = a.createFolder({ title: folderTitle });
  const page = a.create({ folder_id: folder.id, title: pageTitle, body: body("非 BMP 标题正文") });
  let revision = 1;
  let lastPageEvent: ReturnType<typeof source.next> = null;
  let pageRevision = 0;
  for (let event = source.next(); event; event = source.next()) {
    const received = { ...event, revision: revision++ };
    target.receive(received);
    assert.deepEqual(target.conflicts(), []);
    source.acknowledge(event.key, event.operationId, received.revision);
    if (event.key === JSON.stringify(["project", "document", page.id])) {
      lastPageEvent = event;
      pageRevision = received.revision;
    }
  }
  assert.equal(b.getFolder(folder.id).title, folderTitle);
  assert.equal(b.get(page.id).title, pageTitle);
  assert.ok(lastPageEvent);
  const envelope = lastPageEvent.value as { project: unknown; record: Record<string, unknown> };
  target.receive({ ...lastPageEvent, base: pageRevision, operationId: "long-title", revision: revision++,
    value: { ...envelope, record: { ...envelope.record, title: longTitle } } });
  assert.deepEqual(target.conflicts(), []);
  assert.equal(b.get(page.id).title, longTitle);
});

test("Pages sync carries a template as one, leaves other documents' records as they were, and a record without the mark takes none away", async t => {
  const root = await mkdtemp(join(tmpdir(), "pages-sync-templates-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const { a, b, source, target } = openPagesSyncPair(t, root);
  const page = a.create({ title: "Draft", body: body("Text") }), template = a.create(a.templateDraft(page.id, "Guide"));
  const sent = new Map<string, { event: NonNullable<ReturnType<typeof source.next>>; revision: number; record: Record<string, unknown> }>();
  let revision = 1;
  for (let event = source.next(); event; event = source.next()) {
    target.receive({ ...event, revision });
    source.acknowledge(event.key, event.operationId, revision);
    const { record } = event.value as { record: Record<string, unknown> };
    sent.set(String(record.id), { event, revision: revision++, record });
  }
  assert.deepEqual(target.conflicts(), []);
  assert.equal(b.get(template.id).template_key, template.template_key);
  assert.equal(b.get(page.id).template_key, undefined);
  assert.equal("template_key" in sent.get(page.id)!.record, false);
  const last = sent.get(template.id)!, { template_key: _mark, ...without } = last.record;
  target.receive({ ...last.event, base: last.revision, operationId: "without-mark", revision, value: { ...last.event.value as object, record: { ...without, title: "Renamed" } } });
  assert.deepEqual(target.conflicts(), []);
  assert.deepEqual([b.get(template.id).title, b.get(template.id).template_key], ["Renamed", template.template_key]);
});

test("F-pm3-13: Pages sync allows same-project portable object links and refuses cross-project or unsafe links", async t => {
  const root = await mkdtemp(join(tmpdir(), "pages-sync-links-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const { a, b, source, target } = openPagesSyncPair(t, root);
  const linkBody = (hrefs: readonly string[]): PagesBody => ({
    type: "doc",
    content: hrefs.map(href => ({
      type: "paragraph",
      content: [{ type: "text", text: "回链", marks: [{ type: "link", attrs: { href } }] }],
    })),
  });
  const allowedLinks = [
    objectLink("project", { surface: PAGES_PLUGIN_ID, id: "doc-1", title: "中文 标题" }),
    objectLink("project", { surface: builtinPluginUuid("inbox"), id: "inbox-1" }),
    objectLink("project", { kind: "pages_document", id: "doc-2" }),
  ];
  const page = a.create({ title: "带回链的文稿", body: linkBody(allowedLinks) });
  const event = source.next();
  assert.ok(event);
  target.receive({ ...event, revision: 1 });
  assert.deepEqual(target.conflicts(), []);
  source.acknowledge(event.key, event.operationId, 1);
  assert.deepEqual(b.get(page.id).body, page.body);

  const rejectedLinks = [
    objectLink("other", { surface: PAGES_PLUGIN_ID, id: "doc-1" }),
    `//evil.example/projects/project/?openPlugin=${PAGES_PLUGIN_ID}`,
    "/\\evil.example",
    `/projects/project/../other/?openPlugin=${PAGES_PLUGIN_ID}`,
    "./local.md",
    `/projects/project/?openPlugin=${PAGES_PLUGIN_ID}\nfoo`,
  ];
  for (const href of rejectedLinks) {
    a.update(page.id, { body: linkBody([href]) });
    assert.throws(
      () => source.next(),
      (error: unknown) => error instanceof ActionError && error.details?.reason === "pages.error.sync_local_link",
    );
  }
  const envelope = event.value as { project: unknown; record: Record<string, unknown> };
  target.receive({
    ...event,
    base: 1,
    operationId: "foreign-project-link",
    revision: 2,
    value: { ...envelope, record: { ...envelope.record, body: linkBody([objectLink("other", { surface: PAGES_PLUGIN_ID, id: "doc-1" })]) } },
  });
  assert.equal(target.conflicts().length, 1);
  assert.equal(target.conflicts()[0]!.waiting, true);
  assert.equal(target.conflicts()[0]!.reason, "pages.error.sync_local_link");
  assert.deepEqual(b.get(page.id).body, page.body);
});

test("F-pm3-18: createPagesSyncContent projects only image.attrs.src, ignores data:image text in prose/code, and never mutates input", async () => {
  const codec = createPagesSyncContent({ spaceId: "alice", authorize() {} });
  const png = Buffer.alloc(64, 31);
  const validUri = "data:image/png;base64," + png.toString("base64");
  const malformedUri = "data:image/png;base64,abc";
  const value = {
    project: { id: "project", title: "Pages" },
    record: {
      body: {
        type: "doc",
        content: [
          { type: "code_block", content: [{ type: "text", text: malformedUri }] },
          { type: "paragraph", content: [{ type: "text", text: validUri }] },
          { type: "callout", content: [{ type: "image", attrs: { src: validUri, alt: malformedUri } }] },
        ],
      },
    },
  };
  const snapshot = structuredClone(value);
  const encoded = codec.encode("asset", value);
  assert.deepEqual(value, snapshot, "encode must not mutate caller input in place");
  const pngBlobs = encoded.blobs.filter(blob => Buffer.from(blob.bytes).equals(png));
  assert.equal(pngBlobs.length, 1, "only the real image node's src is projected to a blob");
  const restored = await codec.decode("asset", encoded.value, async ref => {
    const found = encoded.blobs.find(blob => blob.digest === ref.digest && blob.size === ref.size);
    assert.ok(found);
    return found.bytes;
  });
  assert.deepEqual(restored, snapshot);

  const badImage = {
    project: { id: "project", title: "Pages" },
    record: { body: { type: "doc", content: [{ type: "image", attrs: { src: malformedUri } }] } },
  };
  assert.throws(
    () => codec.encode("asset", badImage),
    (error: unknown) => error instanceof ActionError && error.code === "pages.sync_invalid",
  );
});

test("blank page and folder titles survive save, read and copy without storing a display label", async t => {
  const home = await mkdtemp(join(tmpdir(), "pages-untitled-"));
  const store = openPagesStore(home, "a"), target = openPagesStore(home, "b");
  t.after(async () => { store.close(); target.close(); await rm(home, { recursive: true, force: true }); });
  const folder = store.createFolder({});
  assert.equal(store.getFolder(folder.id).title, "");
  const doc = store.create({ folder_id: folder.id });
  assert.equal(store.get(doc.id).title, "");
  const exported = store.exportRecord(doc.id);
  assert.equal(target.putRecord(exported.record, randomUUID()).title, "");
  store.update(doc.id, { title: "未命名文档" });
  assert.equal(store.get(doc.id).title, "未命名文档");
});

/** Pages alone, over a library in memory, with a clock the test moves; `sql` is every statement a read ran. */
function pagesOnHome(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-01T08:00:00.000Z") });
  const db = new DatabaseSync(":memory:"), sql: string[] = [];
  t.after(() => db.close());
  db.exec(PAGES_DATABASE.schema);
  const store = new PagesStore({ requests: requestsOver(db),
    get: (text, parameters = []) => { sql.push(text); return db.prepare(text).get(...parameters); },
    all: (text, parameters = []) => { sql.push(text); return db.prepare(text).all(...parameters); },
    run: (text, parameters = []) => db.prepare(text).run(...parameters),
  }, "project");
  const handlers = createPagesActionHandlers({ ...ownPartitionStores<PagesStore>(run => run(store)), modelAvailability: () => assert.fail("no model is asked"), prepareImport: () => assert.fail("nothing is imported") });
  const reader: ActionCallContext = { actor_id: "owner", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["pages:read"] };
  const { actions, boundActions } = createIsolatedPluginHarness({ defaultCaller: reader, plugins: [{ id: PAGES_PLUGIN_ID,
    actions: PAGES_ACTIONS.map(action => ({ ...action, provider: { provider_id: PAGES_PLUGIN_ID, plugin_id: PAGES_PLUGIN_ID, kind: "plugin", title: "Pages" }, availability: { available: true } })),
    invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input) }] });
  return { store, sql, reader, actions, boundActions,
    /** One more minute has passed. */
    later() { t.mock.timers.setTime(Date.now() + 60_000); },
    /** As the home reads it: every page of the overview, checked against what the Manifest declares. */
    async overview() {
      const answer = await readPresentationOverview(page => boundActions.invoke(pagesActions.overview, page), new AbortController().signal);
      assert.deepEqual(presentationOverviewProblems(pagesManifest.presentation!.overview!, answer), []);
      return answer;
    } };
}

test("118-3 the home gets the documents edited last, newest first, with their names and times and never their text", async t => {
  const f = pagesOnHome(t);
  assert.deepEqual(validatePresentationDeclaration(pagesManifest), []);
  const made = new Map(["Oldest", "Second", "Third", "Fourth", "", "Sixth", "Removed"].map(title => {
    f.later();
    return [title, f.store.create({ title, body: body("Secret text"), starred: title === "Second" }).id];
  }));
  const idOf = (title: string) => made.get(title)!;
  f.later();
  const template = f.store.create({ title: "Meeting notes", template_key: randomUUID() });
  f.store.delete(idOf("Removed"));
  f.later();
  f.store.update(idOf("Oldest"), { body: body("Secret text, edited") });
  f.sql.length = 0;
  const { subjects, start } = await f.overview();
  // Being starred moves nothing up, a template is not a document here, and what the library no longer has is not named.
  assert.deepEqual(subjects.map(subject => subject.id), ["Oldest", "Sixth", "", "Fourth", "Third", "Second"].map(idOf));
  assert.equal(subjects.some(subject => subject.id === template.id), false);
  assert.deepEqual(start, [{ capability_id: pagesActions.create.capability_id }]);

  const document = pagesManifest.presentation!.objects.find(object => object.kind === "pages_document")!, row = presentationFormFields(document, "row")!;
  assert.equal(row.form, "row");
  const { items } = await f.boundActions.invoke(pagesActions.presentation, { subjects, fields: [...row.fields] });
  assert.doesNotMatch(f.sql.join("\n"), /SELECT \*|body_json/u, "neither read opens a document's text");
  assert.deepEqual(items.map(item => [item.subject.id, item.state, Object.keys(item.values!), item.values!.updated_at]),
    subjects.map(({ id }) => [id, "ok", ["title", "updated_at"], f.store.get(id).updated_at]));
  assert.equal(items[0]!.values!.title, "Oldest");
  const asked = await f.boundActions.invoke(pagesActions.presentation, { subjects: [subjects[0]!], fields: ["updated_at", "body"] });
  assert.deepEqual(asked.items[0]!.values, { updated_at: f.store.get(idOf("Oldest")).updated_at }, "the text is not a field, even when asked for");
  const folder = f.store.createFolder({ title: "Filed" });
  const filed = await f.boundActions.invoke(pagesActions.presentation, { subjects: [{ kind: "pages_folder", id: folder.id }], fields: ["title", "updated_at"] });
  assert.deepEqual(filed.items[0]!.values, { title: "Filed", updated_at: folder.updated_at });
});

test("118-3 a library with no document says so, also when all it has is a template", async t => {
  const f = pagesOnHome(t);
  const empty = await f.overview();
  assert.deepEqual([empty.subjects, empty.summary], [[], { key: "pages.presentation.empty" }]);
  f.store.create({ title: "Meeting notes", template_key: randomUUID() });
  assert.deepEqual(await f.overview(), empty);
  f.store.create({ title: "First" });
  const { subjects, summary } = await f.overview();
  assert.deepEqual([subjects.length, summary], [1, { key: "pages.presentation.summary" }]);
});

test("118-3 without pages:read neither the overview nor a document's name and time is given", async t => {
  const f = pagesOnHome(t), { id } = f.store.create({ title: "Private" });
  f.sql.length = 0;
  const stranger = { ...f.reader, permissions: ["pages:write"] };
  await assert.rejects(f.actions.invoke(stranger, pagesActions.overview, {}), { code: "actions.forbidden" });
  await assert.rejects(f.actions.invoke(stranger, pagesActions.presentation, { subjects: [{ kind: "pages_document", id }], fields: ["title", "updated_at"] }), { code: "actions.forbidden" });
  assert.deepEqual(f.sql, [], "a refused read never reaches the library");
});

test("118-3 a document's row on the project home shows it and leads to it, and its start makes one and opens it", { timeout: 60_000 }, async t => {
  const pages = await servePages(t), home = `/projects/${pages.project.project_id}/api/host/surface-home`;
  const first = (await pages.bound.invoke(pagesActions.create, { title: "Plan" })).document;
  type Target = { installation: unknown };
  type Home = { groups: Array<{ owner_plugin_id?: string; items: Array<{ subject: { kind: string; id: string } }>; plugin_card?: { start?: Target[] } }>;
    display: { rows: Array<Target & { subject: { kind: string; id: string }; read: { values?: Record<string, unknown> } }> } };
  const post = async <T>(path: string, input: unknown): Promise<T> => {
    const response = await pages.rawRequest(path, { method: "POST", body: input });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json() as Promise<T>;
  };
  const read = async () => {
    const answer = await post<Home>(home, {});
    return { group: answer.groups.find(group => group.owner_plugin_id === PAGES_PLUGIN_ID)!, rows: answer.display.rows };
  };
  const click = <T>(target: unknown) => post<T>(home + "/click", { owner_plugin_id: PAGES_PLUGIN_ID, target });
  const { group, rows } = await read(), subject = { kind: "pages_document", id: first.id };
  assert.deepEqual(group.items.map(item => item.subject), [subject]);
  const [row] = rows;
  assert.deepEqual([row!.subject, row!.read.values], [subject, { title: "Plan", updated_at: first.updated_at }]);
  type Stage = { kind: string; owner_plugin_id: string; item_id: string };
  // The row itself asks for a look first; the look's own button goes on to the document.
  const looked = await click<{ kind: string }>({ kind: "peek", subject, installation: row!.installation });
  assert.equal(looked.kind, "peek");
  const opened = await click<Stage>({ kind: "object", subject, installation: row!.installation });
  assert.deepEqual([opened.kind, opened.owner_plugin_id, opened.item_id], ["stage", PAGES_PLUGIN_ID, first.id]);

  const started = await click<{ kind: string; result: { document: { id: string } }; stage?: Stage }>(group.plugin_card!.start![0]);
  assert.deepEqual([started.kind, started.stage?.item_id], ["invoked", started.result.document.id]);
  assert.notEqual(started.result.document.id, first.id);
  const blank = (await read()).rows.find(item => item.subject.id === started.result.document.id)!;
  assert.equal(blank.read.values!.title, pageText("zh", "pages")("pages.doc.untitled"), "without a title it is called what the Pages list calls it");
});

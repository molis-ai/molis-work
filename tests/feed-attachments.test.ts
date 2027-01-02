import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginBackgroundClient, PluginJobControl, PluginMaterialsClient, PluginOwnerFilesClient, PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectorSourceClient, SourceAttachmentSave } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { SourceAttachment } from "@molis-ai/molis-work-contracts/services/connector-host";
import { feedAttachmentActions, FeedAttachments, feedCaptureContent, feedItemContext, feedOutRuleMatches } from "@molis-ai/molis-work-plugin-feed";
import { askForAttachments, fromProjectConnection, nextAskedAttachment } from "@molis-ai/molis-work-plugin-feed/store";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { plainMarkdown } from "@molis-ai/molis-work-plugin-sdk/html-text";
import { accountSourceRecord } from "./fixtures/feed-account-source.js";
import { createLocalFeedApplication, feedDatabaseOf } from "./fixtures/feed-library.js";

// 124-5, the user's decisions of 2026-12-24: a message's files are kept as they are, and the text of one is read only when the person asks about it.

const pdf: SourceAttachment = { attachment_id: "1", name: "布景清单.pdf", media_type: "application/pdf", byte_length: 1_200_000 };
const files: readonly SourceAttachment[] = [pdf,
  { attachment_id: "2", name: "报价.xls", media_type: "application/vnd.ms-excel", byte_length: 86_000 },
  { attachment_id: "3", name: "搭建录像.mov", media_type: "video/quicktime", byte_length: 18_000_000 },
  { attachment_id: "4.0", name: "../../lights.exe", media_type: "application/pdf", byte_length: 3_000_000 },
  { attachment_id: "5", name: "扫描.pdf", media_type: "application/pdf", byte_length: 40_000_000 },
  { attachment_id: "6", name: "sign-in.html", media_type: "text/html", byte_length: 900 }];
const code = (expected: string) => (error: unknown) => error instanceof ActionError && error.code === expected;
const refused = (value: string, details?: { status: number }) => Object.assign(new Error(value), { code: value, details });
const until = async (reached: () => boolean) => { for (let waited = 0; !reached() && waited < 400; waited++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(reached()); };

/** Feed's own folder, in memory. */
function folder() {
  const kept = new Map<string, Uint8Array>();
  const under = (at: string) => [...kept.keys()].filter(path => path.startsWith(`${at}/`));
  const client = {
    stat: (path: string) => { const bytes = kept.get(path); return bytes ? { kind: "file", byte_length: bytes.length } : under(path).length ? { kind: "directory" } : null; },
    read: (path: string) => kept.get(path) ?? null,
    open: (path: string) => { const bytes = kept.get(path); return bytes ? blobFromBytes(bytes) : null; },
    list: (path: string) => [...new Set(under(path).map(one => one.slice(path.length + 1).split("/")[0]!))].map(name => ({ name, kind: "directory" as const })),
    write: async <T>(run: (writer: PluginOwnerFilesWriter) => T) => run({ removeTree: (path: string) => { for (const one of under(path)) kept.delete(one); } } as PluginOwnerFilesWriter),
  } as unknown as PluginOwnerFilesClient;
  return { kept, client };
}

function rig(t: TestContext, retry: readonly number[] = [5]) {
  const directory = mkdtempSync(join(tmpdir(), "feed-attachments-")); t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(directory, { recursive: true });
  const database = join(directory, "project.sqlite"); seedDemoBoard(database);
  const store = new LocalProjectDatabase(database); t.after(() => store.close());
  const feed = createLocalFeedApplication(store.db, undefined, DEMO_PROJECT_ID), sql = fromProjectConnection(feedDatabaseOf(store.db, DEMO_PROJECT_ID));
  const source = feed.sources.upsert(accountSourceRecord("gmail", { status: "active" }));
  const box = folder(), asked: SourceAttachmentSave[] = [], reads: string[] = [];
  let fetch: (request: SourceAttachmentSave) => Promise<void> = async () => {};
  const connector = { async saveAttachment(request: SourceAttachmentSave) { asked.push(request); await fetch(request); box.kept.set(request.file, Buffer.from(`bytes of ${request.attachment_id}`)); return { byte_length: 1 }; } } as unknown as PluginConnectorSourceClient;
  const materials = { async extract({ file_name }: { file_name: string }) { reads.push(file_name); return { text: `text of ${file_name}`, pages: [], coverage: {} }; } } as unknown as PluginMaterialsClient;
  const attachments = new FeedAttachments({ feed, projectId: DEMO_PROJECT_ID, sql, files: box.client, connector, materials }, retry);
  const breaks: Error[] = [], commit = async <T>(body: () => T) => { const fault = breaks.shift(); if (fault) throw fault; return sql.transaction(body); };
  const message = (external: string, list: readonly SourceAttachment[] = files, revision = 1) => feed.ingestItem({ source, externalId: `${source.source_id}:${external}`, title: "布景清单，请查收", summary: "请确认", body: "附件里是布景。",
    kind: "message", occurredAt: new Date().toISOString(), attention: false, attachments: list, signal: { signal_id: `signal-${external}`, revision } }).item;
  const caller = { actor_id: "owner", audience: "user", project_id: DEMO_PROJECT_ID, permissions: [] } as unknown as ActionExecutionContext;
  const handlers = attachments.handlers((_caller, body) => commit(body));
  const run = async <Input, Output>(action: { capability_id: string }, input: Input, signal?: AbortSignal): Promise<Output> =>
    await handlers.find(one => one.capability_id === action.capability_id)!.handle(signal ? { ...caller, signal } : caller, input) as Output;
  /** The job the installation keeps. `revoke` takes the person's leave back, as its next check finds. */
  const start = () => {
    const stop = new AbortController(); let revoked = false;
    const control = { signal: stop.signal, assert_authority_current() { if (revoked) throw refused("plugin.grant_denied"); }, async beforeEffect() {} } as unknown as PluginJobControl;
    let done: Promise<unknown> = Promise.resolve();
    attachments.keep({ keep: (_id: string, job: (control: PluginJobControl) => Promise<void>) => { done = job(control); return { done, cancel() {} }; } } as unknown as PluginBackgroundClient, (_control, body) => commit(body));
    t.after(() => stop.abort());
    return { revoke() { revoked = true; }, ended: () => done.catch(() => {}), async stop() { stop.abort(); await done.catch(() => {}); } };
  };
  /** The same, until it has nothing left to do. */
  const work = async (rounds = 2) => {
    const job = start();
    for (let waited = 0; waited < 200 && (waited < rounds || nextAskedAttachment(sql)); waited++) await new Promise(resolve => setTimeout(resolve, 5));
    await job.stop();
  };
  const view = (itemId: string) => attachments.views(feed.getFeedItem(DEMO_PROJECT_ID, itemId));
  return { feed, sql, source, attachments, box, materials, asked, reads, message, commit, breaks, run, start, work, view, fetches(next: typeof fetch) { fetch = next; },
    ask: (itemId: string) => askForAttachments(sql, itemId, new Date().toISOString()) };
}

test("a message lists its files with what can be done with each: a program and a web page are only kept, a video is not read", t => {
  const f = rig(t), item = f.message("m1");
  assert.deepEqual(f.view(item.item_id).map(({ name, byte_length, state, opens, asks }) => ({ name, byte_length, state, opens, asks })), [
    { name: "布景清单.pdf", byte_length: 1_200_000, state: "listed", opens: "beside", asks: true },
    { name: "报价.xls", byte_length: 86_000, state: "listed", opens: null, asks: true },
    { name: "搭建录像.mov", byte_length: 18_000_000, state: "listed", opens: "program", asks: false },
    { name: "../../lights.exe", byte_length: 3_000_000, state: "listed", opens: null, asks: false },
    { name: "扫描.pdf", byte_length: 40_000_000, state: "listed", opens: "program", asks: true },
    { name: "sign-in.html", byte_length: 900, state: "listed", opens: null, asks: true },
  ]);
  const named = (name: string) => f.view(f.message(name, [{ ...pdf, name }]).item_id)[0]!;
  for (const name of ["run.py", "run.js", "run.mjs", "run.ts", "run.tsx", "site.css", "job.yaml", "run.sh", "run.command", "macro.xlsm", "all.zip", "drawing.svg", "nothing"]) {
    assert.equal(named(name).opens, null, name);
    assert.match(named(name).file, /\/[0-9a-f]{32}$/u, `${name} keeps no ending a computer would run it by`);
  }
  // An older Office file, or one of OpenDocument, carries macros under its ordinary name; Word runs those of a `.doc` renamed to `.rtf` too (C-06).
  for (const name of ["a.xls", "a.doc", "a.ppt", "a.rtf", "a.odt", "a.ods", "a.odp"]) assert.deepEqual([named(name).opens, named(name).asks, /\.[a-z]+$/u.test(named(name).file)], [null, true, false], name);
  assert.deepEqual(["a.docx", "a.epub", "a.log", "a.csv", "a.heic", "a.mp3"].map(name => named(name).opens), ["program", "program", "beside", "beside", "program", "program"]);
  const large = f.view(f.message("large", ["a.csv", "a.txt", "a.json", "a.pdf", "a.png"].map((name, at) => ({ ...pdf, attachment_id: String(at), name, byte_length: 40_000_000 }))).item_id);
  assert.deepEqual(large.map(file => file.opens), [null, null, null, "program", "program"], "a program reads an old workbook named .csv as the workbook it is");
  for (const { file, name } of f.view(item.item_id)) {
    assert.match(file, new RegExp(`^attachments/${item.item_id}/[0-9a-f]{32}(?:\\.[a-z0-9]+)?$`, "u"), "a sender's name is never a path");
    if (name.endsWith(".exe")) assert.doesNotMatch(file, /exe/u);
  }
});

test("new mail's files are kept in the background, whatever their size, and none of them is read", async t => {
  const f = rig(t), item = f.message("m1");
  f.ask(item.item_id); await f.work();
  assert.deepEqual(f.view(item.item_id).map(file => file.state), files.map(() => "here"));
  assert.deepEqual(f.asked.map(({ item_id, attachment_id, slot_id, integration_id, record_key }) => ({ item_id, attachment_id, slot_id, integration_id, record_key })),
    files.map(({ attachment_id }) => ({ item_id: "m1", attachment_id, slot_id: "gmail", integration_id: "gmail", record_key: f.source.source_id })), "one after another, in the message's order");
  assert.deepEqual(f.reads, [], "keeping a file is not reading it");
});

test("only the file asked about is read, and only from this computer", async t => {
  const f = rig(t), item = f.message("m1"), [first, second] = f.view(item.item_id);
  await assert.rejects(f.run(feedAttachmentActions.read, { subject_id: first!.subject_id }), code("feed.attachment_not_here"));
  assert.deepEqual(f.asked, [], "a question never downloads by itself");
  await f.run(feedAttachmentActions.save, { item_id: item.item_id, attachment_id: "1" });
  const read = await f.run<unknown, { content: string; title: string; subject: unknown }>(feedAttachmentActions.read, { subject_id: first!.subject_id });
  assert.deepEqual([read.title, read.content, read.subject], ["布景清单.pdf", "text of 布景清单.pdf", { kind: "feed_attachment", id: first!.subject_id }]);
  assert.deepEqual(f.reads, ["布景清单.pdf"]);
  await assert.rejects(f.run(feedAttachmentActions.read, { subject_id: second!.subject_id }), code("feed.attachment_not_here"));
  await assert.rejects(f.run(feedAttachmentActions.read, { subject_id: "nothing" }), code("feed.attachment_not_found"));
});

test("a question sent while its file is still coming waits for it, and presses at once share one download", async t => {
  const f = rig(t), item = f.message("m1"), arrived = Promise.withResolvers<void>();
  f.fetches(() => arrived.promise);
  const save = () => f.run(feedAttachmentActions.save, { item_id: item.item_id, attachment_id: "1" });
  const pressed = [save(), save()], question = f.run<unknown, { content: string }>(feedAttachmentActions.read, { subject_id: f.view(item.item_id)[0]!.subject_id });
  assert.equal(f.view(item.item_id)[0]!.state, "coming");
  arrived.resolve(); await Promise.all(pressed);
  assert.equal((await question).content, "text of 布景清单.pdf");
  assert.equal(f.asked.length, 1);
});

test("a file kept just before the app ended is not fetched again, and the background goes on to the next", async t => {
  const f = rig(t), item = f.message("m1");
  f.ask(item.item_id);
  f.box.kept.set(f.view(item.item_id)[0]!.file, Buffer.from("kept, but not noted"));
  await f.work();
  assert.equal(nextAskedAttachment(f.sql), null);
  assert.deepEqual(f.view(item.item_id).map(file => file.state), files.map(() => "here"));
  assert.ok(!f.asked.some(({ attachment_id }) => attachment_id === "1"));
});

test("reading a message needs no leave to read files: what is here is what was noted, and a press finds one that was taken away and fetches it", async t => {
  const f = rig(t), item = f.message("m1", [pdf]), press = () => f.run(feedAttachmentActions.save, { item_id: item.item_id, attachment_id: "1" });
  await press();
  const { file } = f.view(item.item_id)[0]!, stat = t.mock.method(f.box.client, "stat");
  assert.equal(f.view(item.item_id)[0]!.state, "here");
  assert.equal(stat.mock.callCount(), 0, "the message is read without the files");
  f.box.kept.delete(file);
  await press();
  assert.equal(f.box.kept.has(file), true);
  assert.equal(f.asked.length, 2);
  await press();
  assert.equal(f.asked.length, 2, "one that is here is not fetched again");
});

test("when the person leaves a page whose download the background waits for, the background fetches it itself and goes on", async t => {
  const f = rig(t), item = f.message("m1"), left = new AbortController();
  let first = true;
  f.fetches(async () => { if (!first) return; first = false; await new Promise((_, reject) => left.signal.addEventListener("abort", () => reject(left.signal.reason as Error))); });
  const pressed = f.run(feedAttachmentActions.save, { item_id: item.item_id, attachment_id: "1" }, left.signal);
  f.ask(item.item_id);
  setTimeout(() => left.abort(), 30);
  await Promise.all([assert.rejects(pressed, { name: "AbortError" }), f.work()]);
  assert.deepEqual(f.view(item.item_id).map(file => file.state), files.map(() => "here"));
});

test("a question about a file goes on when the person leaves the page that began its download", async t => {
  const f = rig(t), item = f.message("m1", [pdf]), left = new AbortController(), subject_id = f.view(item.item_id)[0]!.subject_id;
  let first = true;
  f.fetches(async () => { if (!first) return; first = false; await new Promise((_, reject) => left.signal.addEventListener("abort", () => reject(left.signal.reason as Error))); });
  const working = f.work(120);
  const pressed = f.run(feedAttachmentActions.save, { item_id: item.item_id, attachment_id: "1" }, left.signal).catch((error: Error) => error.name);
  const question = f.run<unknown, { content: string }>(feedAttachmentActions.read, { subject_id });
  setTimeout(() => left.abort(), 30);
  assert.equal(await pressed, "AbortError");
  assert.equal((await question).content, "text of 布景清单.pdf");
  await working;
});

test("the files of a mail the person set aside are read by no model, and still open for the person", async t => {
  const f = rig(t), item = f.message("m1", [pdf]), subject_id = f.view(item.item_id)[0]!.subject_id;
  await f.run(feedAttachmentActions.save, { item_id: item.item_id, attachment_id: "1" });
  f.feed.setDisposition(DEMO_PROJECT_ID, item.item_id, "archived");
  await assert.rejects(f.run(feedAttachmentActions.read, { subject_id }), code("actions.subject_unavailable"));
  assert.deepEqual(f.reads, []);
  assert.equal((await f.run<unknown, { media_type: string }>(feedAttachmentActions.content, { subject: { kind: "feed_attachment", id: subject_id } })).media_type, "application/pdf");
});

test("setting a message aside during download or extraction keeps attachment text out of a pending answer", async t => {
  const f = rig(t), first = f.message("downloading", [pdf]), arrived = Promise.withResolvers<void>();
  f.fetches(() => arrived.promise);
  const saving = f.run(feedAttachmentActions.save, { item_id: first.item_id, attachment_id: "1" });
  const ask = (id: string) => f.run(feedAttachmentActions.read, { subject_id: f.view(id)[0]!.subject_id });
  const pending = assert.rejects(ask(first.item_id), code("actions.subject_unavailable"));
  f.feed.setDisposition(DEMO_PROJECT_ID, first.item_id, "archived");
  arrived.resolve();
  await Promise.all([saving, pending]);
  assert.deepEqual(f.reads, [], "a message ignored during download is never sent for extraction");

  const second = f.message("extracting", [pdf]), extract = f.materials.extract!;
  await f.run(feedAttachmentActions.save, { item_id: second.item_id, attachment_id: "1" });
  f.materials.extract = async (...args) => {
    const result = await extract(...args);
    f.feed.setDisposition(DEMO_PROJECT_ID, second.item_id, "archived");
    return result;
  };
  await assert.rejects(ask(second.item_id), code("actions.subject_unavailable"));
  assert.deepEqual(f.reads, [pdf.name]);
});

test("a model given a mail whose text was too large is told that this is not all of it", t => {
  const f = rig(t), item = f.feed.getFeedItem(DEMO_PROJECT_ID, f.message("m1", []).item_id);
  for (const given of [feedCaptureContent, feedItemContext]) {
    assert.match(given({ ...item, body: null, body_omitted: true }), /too large to read/u);
    assert.doesNotMatch(given(item), /too large to read/u);
  }
});

test("a file that could not be fetched says why, does not hold up the next one, and can be tried again", async t => {
  const f = rig(t), item = f.message("m1"), reasons = ["connector.source_pull.attachment_gone", "host.owner_file_no_space", "connector.source_pull.account_unavailable", "connector.plugin_requests.content_refused"];
  f.fetches(async ({ attachment_id }) => { const reason = reasons[Number(attachment_id[0]) - 1]; if (reason) throw refused(reason); });
  f.ask(item.item_id); await f.work();
  assert.deepEqual(f.view(item.item_id).map(file => file.state), ["gone", "no_space", "account", "failed", "here", "here"]);
  const job = f.start(), before = f.asked.length;
  f.fetches(async () => { throw refused("connector.plugin_requests.content_refused"); });
  await until(() => f.asked.length > before); await new Promise(resolve => setTimeout(resolve, 60)); await job.stop();
  assert.deepEqual(f.asked.slice(before).map(({ attachment_id }) => attachment_id), ["4.0"], "a lasting failure waits for the person; one that may have passed is tried once more after a start");
  f.fetches(async () => { throw refused("host.owner_file_no_space"); });
  await assert.rejects(f.run(feedAttachmentActions.save, { item_id: item.item_id, attachment_id: "2" }), code("feed.attachment_no_space"));
  f.fetches(async () => {});
  await f.run(feedAttachmentActions.save, { item_id: item.item_id, attachment_id: "2" });
  assert.equal(f.view(item.item_id)[1]!.state, "here");
});

test("a break of the network holds the files back, and they come by themselves when it is over", async t => {
  const f = rig(t, [5, 5, 60_000]), item = f.message("m1");
  let down = true;
  f.fetches(async () => { if (down) throw refused("connector.plugin_requests.upstream"); });
  f.ask(item.item_id); f.start();
  await until(() => f.asked.length === 3);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(f.asked.length, 3, "it rests longer each time, and does not go through the whole line against a dead network");
  assert.equal(f.view(item.item_id)[0]!.state, "failed", "meanwhile the row says so, and can be pressed");
  down = false; f.attachments.wake();
  await until(() => f.view(item.item_id).every(file => file.state === "here"));
});

test("a limit of the service is waited out, a plain refusal is not, and what failed before the app was closed is tried again", async t => {
  const f = rig(t), item = f.message("m1", files.slice(0, 3)), tries = new Map<string, number>();
  const answers: Record<string, number[]> = { 1: [429, 503], 2: [403], 3: [404, 404] };
  f.fetches(async ({ attachment_id }) => {
    const nth = tries.get(attachment_id) ?? 0, status = answers[attachment_id]![nth];
    tries.set(attachment_id, nth + 1);
    if (status) throw refused("connector.source_pull.attachment_refused", { status });
  });
  f.ask(item.item_id); const job = f.start();
  await until(() => f.view(item.item_id).filter(file => file.state === "here").length === 2);
  await job.stop();
  assert.deepEqual([...tries], [["1", 3], ["2", 2], ["3", 1]]);
  answers["3"] = []; f.start();
  await until(() => f.view(item.item_id)[2]!.state === "here");
});

test("an error nobody foresaw neither ends the background nor holds up the files after it", async t => {
  const f = rig(t), item = f.message("m1");
  f.breaks.push(new Error("database is locked"), new Error("database is locked"));
  f.ask(item.item_id); f.start();
  await until(() => f.view(item.item_id).every(file => file.state === "here"));
  f.message("m2", []); const later = f.message("m3", [pdf]);
  f.ask(later.item_id); f.attachments.wake();
  await until(() => f.view(later.item_id)[0]!.state === "here");
});

test("a database that cannot be read or written for a moment ends neither the background nor a question's wait", async t => {
  const f = rig(t, [5]), item = f.message("m1", [pdf]), all = f.sql.all.bind(f.sql); let once = true;
  t.mock.method(f.sql, "all", ((query: string, ...given: []) => { if (once && query.includes("state = 'failed'")) { once = false; throw new Error("database is locked"); } return all(query, ...given); }) as typeof f.sql.all);
  f.ask(item.item_id); f.start();
  await until(() => f.view(item.item_id)[0]!.state === "here");
  assert.equal(once, false);

  const g = rig(t, [60_000]), other = g.message("m1", [pdf]), subject_id = g.view(other.item_id)[0]!.subject_id, left = new AbortController();
  g.start(); await new Promise(resolve => setTimeout(resolve, 20));
  let first = true;
  g.fetches(async () => {
    // The failure cannot be written down either.
    if (!first) { g.breaks.push(new Error("database is locked")); throw refused("connector.plugin_requests.timeout"); }
    first = false; await new Promise((_, reject) => left.signal.addEventListener("abort", () => reject(left.signal.reason as Error)));
  });
  const pressed = g.run(feedAttachmentActions.save, { item_id: other.item_id, attachment_id: "1" }, left.signal).catch(() => {});
  await until(() => g.asked.length === 1);
  const question = g.run(feedAttachmentActions.read, { subject_id }).then(() => "answered", (error: ActionError) => error.code);
  left.abort(); await pressed;
  assert.equal(await Promise.race([question, new Promise(resolve => setTimeout(resolve, 2_000, "still waiting"))]), "feed.attachment_not_here");
});

test("when the background has ended nothing is said to be coming, and a question about a file somebody left ends", async t => {
  const f = rig(t), item = f.message("m1", [pdf]), other = f.message("m2", [pdf]), subject_id = f.view(item.item_id)[0]!.subject_id, left = new AbortController();
  const job = f.start(), stuck = Promise.withResolvers<void>();
  f.fetches(async () => { await stuck.promise; throw refused("connector.plugin_requests.upstream"); });
  f.ask(other.item_id); f.attachments.wake();
  await until(() => f.asked.length === 1);
  assert.equal(f.view(other.item_id)[0]!.state, "coming");
  const pressed = f.run(feedAttachmentActions.save, { item_id: item.item_id, attachment_id: "1" }, left.signal).catch((error: Error) => error.name);
  await until(() => f.asked.length === 2);
  const question = f.run(feedAttachmentActions.read, { subject_id }).then(() => "answered", (error: ActionError) => error.code);
  job.revoke(); stuck.resolve(); await job.ended();
  assert.deepEqual([await pressed, await question], ["ActionError", "feed.attachment_failed"]);
  const later = f.message("m3", [pdf]);
  f.ask(later.item_id);
  assert.equal(f.view(later.item_id)[0]!.state, "listed");
});

test("a question goes on after its page was left, and ends when the background cannot fetch the file either", async t => {
  const f = rig(t, [60_000]), item = f.message("m1", [pdf]), subject_id = f.view(item.item_id)[0]!.subject_id, left = new AbortController();
  f.start(); await new Promise(resolve => setTimeout(resolve, 20));
  let first = true;
  f.fetches(async () => {
    if (!first) throw refused("connector.plugin_requests.timeout");
    first = false; await new Promise((_, reject) => left.signal.addEventListener("abort", () => reject(left.signal.reason as Error)));
  });
  // The press begins the download before the background, which is woken by it, gets to it.
  const pressed = f.run(feedAttachmentActions.save, { item_id: item.item_id, attachment_id: "1" }, left.signal).catch(() => {});
  await until(() => f.asked.length === 1);
  const question = f.run(feedAttachmentActions.read, { subject_id }).then(() => "answered", (error: ActionError) => error.code);
  left.abort(); await pressed;
  assert.equal(await Promise.race([question, new Promise(resolve => setTimeout(resolve, 2_000, "still waiting"))]), "feed.attachment_failed");
});

test("the list follows the source, and a deleted source takes its files with it", async t => {
  const f = rig(t), item = f.message("m1"), other = f.message("m2", [pdf]);
  f.ask(item.item_id); f.ask(other.item_id); await f.work();
  f.message("m1", [files[1]!], 2);
  assert.deepEqual(f.view(item.item_id).map(file => file.name), ["报价.xls"]);
  assert.equal(f.box.kept.size, files.length + 1);
  f.message("m1", [], 3); f.attachments.tidy(); await f.work();
  assert.deepEqual([...f.box.kept.keys()], [f.view(other.item_id)[0]!.file], "the files of a message without any are cleared away; another message keeps its own");
});

test("rules see a file's name and never what is in it", t => {
  const f = rig(t), item = f.feed.getFeedItem(DEMO_PROJECT_ID, f.message("m1").item_id);
  const rule = (contains: string) => ({ enabled: true, match: { contains } }) as unknown as Parameters<typeof feedOutRuleMatches>[0];
  assert.equal(feedOutRuleMatches(rule("报价.xls"), item), true);
  assert.equal(feedOutRuleMatches(rule("text of"), item), false);
  const mail = { ...item, body: plainMarkdown("New ticket [OPS-12] on \\\\server\\share, *urgent*") };
  for (const words of ["ticket [OPS-12", "\\\\server\\share", "*urgent*"]) assert.equal(feedOutRuleMatches(rule(words), mail), true, words);
});

test("the side panel lists and shows what is here, and a large or unknown kind is not sent to it", async t => {
  const f = rig(t), item = f.message("m1");
  for (const attachment_id of ["1", "2", "5"]) await f.run(feedAttachmentActions.save, { item_id: item.item_id, attachment_id });
  const listed = await f.run<unknown, { entries: { title: string; folder: string[] }[]; next_cursor: string | null }>(feedAttachmentActions.entries, { cursor: null, limit: 2 });
  const rest = await f.run<unknown, typeof listed>(feedAttachmentActions.entries, { cursor: listed.next_cursor, limit: 10 });
  assert.deepEqual([...listed.entries, ...rest.entries].map(entry => [entry.title, entry.folder]), [["布景清单.pdf", ["布景清单，请查收"]], ["报价.xls", ["布景清单，请查收"]], ["扫描.pdf", ["布景清单，请查收"]]]);
  const [first, second] = f.view(item.item_id), shown = (id: string) => f.run<unknown, { data: string; media_type: string; encoding: string }>(feedAttachmentActions.content, { subject: { kind: "feed_attachment", id } });
  const content = await shown(first!.subject_id);
  assert.deepEqual([content.media_type, content.encoding, Buffer.from(content.data, "base64").toString()], ["application/pdf", "base64", "bytes of 1"]);
  await assert.rejects(shown(second!.subject_id), code("feed.attachment_not_shown"));
});

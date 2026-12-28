/// <reference path="../packages/plugin-sdk/tooling/hosted-browser-text.d.ts" />
import { requestsOver } from "./fixtures/plugin-requests.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { RealtimeDraftChange } from "@molis-ai/molis-work-contracts/platform/realtime";
import { ensureStorageSpace, homeSqlitePath, readSqliteStore, registerHomeTables, releaseHeldHomeSqlite, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { TEAM_PAGE_DRAFT_TABLES, teamPageDraft, recoverPageDrafts } from "../apps/local-host/dist/team-page-drafts.js";
import { DatabaseSync } from "node:sqlite";
import { readSharedPage } from "../plugins/native/pages/src/realtime-join.js";
import { PagesStore, PAGES_DATABASE } from "../plugins/native/pages/src/store.js";
import { readTeamPage } from "../plugins/native/pages/src/browser/shared.js";
import type { PlacementPutInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { Slice } from "prosemirror-model";
import { EditorState, TextSelection, type Transaction } from "prosemirror-state";
import type { RealtimeBridge, RealtimeEvent, RealtimeMessage, RealtimeParticipant } from "@molis-ai/molis-work-contracts/platform/realtime";
import { pagesSchema as schema } from "../plugins/native/pages/src/schema.js";
import { applyPageEdits, pageEdits } from "../plugins/native/pages/src/realtime-blocks.js";
import { connectPageEditor, editorRoom, pageOperations, PageReplica } from "../plugins/native/pages/src/realtime-room.js";
import { PendingWords } from "../plugins/native/pages/src/realtime-words.js";
import { cursorAt, cursorDecorations, peerCursorPlugin, peerCursors, readCursor } from "../plugins/native/pages/src/realtime-presence.js";

const page = (...blocks: [string, string][]) => schema.node("doc", null, blocks.map(([id, text]) =>
  schema.node("paragraph", { id }, text ? schema.text(text) : undefined)));
const alice: RealtimeParticipant = { kind: "human", userId: "alice", id: "session-a" };
const ai: RealtimeParticipant = { kind: "ai", userId: "lee", initiator: "lee", id: "bot-b" };
const tick = () => new Promise<void>(resolve => queueMicrotask(resolve));

test("Pages replays queued edits over a remote insertion and recovers the same document after acknowledgement", () => {
  const initial = page(["a", "ab"], ["b", "notes"]);
  const a = new PageReplica(initial), b = new PageReplica(page(["stale", "old local copy"]));
  const local = { edits: pageEdits(initial, page(["a", "aLb"], ["b", "notes"])) };
  const remote = { edits: pageEdits(initial, page(["a", "aRb"], ["b", "done"])) };
  for (const replica of [a, b]) replica.receive("seed", { seed: initial.toJSON() });
  a.enqueue("local", local);
  for (const replica of [a, b]) replica.receive("remote", remote);
  assert.equal(a.document().textContent, "aRLbdone");
  for (const replica of [a, b]) replica.receive("local", local);
  assert.ok(a.document().eq(b.document()));
  assert.equal(b.document().textContent, "aRLbdone");
});

test("reopening preserves an independent store write and only submits what changed since its recorded checkpoint", () => {
  const first = page(["a", "a"], ["b", "b"]);
  const checkpoint = page(["a", "first"], ["b", "b"]);
  const store = page(["a", "first!"], ["b", "b"]);
  const remote = page(["a", "first"], ["b", "remote"]);
  const recover = (local: typeof first) => {
    const room = new PageReplica(local, "1");
    room.receive("0", { seed: first.toJSON() });
    room.receive("1", { edits: pageEdits(first, checkpoint) });
    room.receive("2", { edits: pageEdits(checkpoint, remote) });
    return { room, edits: room.recover() };
  };
  const { room, edits } = recover(store);
  assert.deepEqual(edits.map(edit => edit.id), ["a"]);
  room.enqueue("3", { edits });
  assert.equal(room.document().textContent, "first!remote");
  assert.deepEqual(recover(checkpoint).edits, []);
  assert.deepEqual(recover(remote).edits, []);
});

test("overlapping rewrites preserve both blocks with stable identities on replay; block moves and deletions use ids", () => {
  const initial = page(["a", "old"], ["b", "two"], ["c", "three"]);
  const current = page(["a", "first"], ["b", "two"], ["c", "three"]);
  const operation = { edits: pageEdits(initial, page(["c", "three"], ["a", "second"])) };
  const combined = applyPageEdits(current, operation, "edit");
  assert.deepEqual(Array.from({ length: combined.childCount }, (_, i) => combined.child(i).textContent), ["three", "first", "second"]);
  assert.equal(combined.lastChild?.attrs.copy_of, "a");
  assert.ok(combined.eq(applyPageEdits(current, operation, "edit")));
});

test("a missing room checkpoint cannot turn another person's blocks into local deletions", () => {
  const prior = page(["a", "Notes"], ["b", "Teammate"]);
  const result = (checkpoint: string) => {
    const room = new PageReplica(page(["a", "Notes"]), checkpoint);
    room.receive("seed", { seed: prior.toJSON() });
    room.enqueue("local", { edits: room.recover() });
    return room.document().textContent;
  };
  assert.equal(result("not-in-this-log"), "NotesTeammate");
  assert.equal(result("seed"), "Notes", "the local deletion still applies against its actual checkpoint");
});

test("offline edits retain only the surviving characters at their actual paragraph positions", () => {
  const pending = new PendingWords();
  const initial = EditorState.create({ doc: page(["a", "开头"]) });
  const pasted = initial.tr.replace(3, 3, new Slice(page(["a", "前段"], ["b", "后段"]).content, 1, 1));
  const after = initial.apply(pasted);
  const recover = (transaction: Transaction, typed?: string) =>
    pending.body("local", [transaction], typed).flatMap(edit => edit.spans.map(span => span.text)).join("");
  assert.equal(recover(pasted, "前段\r\n后段"), "前段\n后段");
  const second = after.doc.child(0).nodeSize + 1;
  const erased = after.tr.delete(second, second + 1);
  assert.equal(recover(erased), "前段\n段");
  assert.equal(recover(after.apply(erased).tr.delete(second - 2, second)), "前段段");
  assert.deepEqual(pending.title("title", "🍐", { before: "🍏", end: 2, inserted: null }),
    [{ id: "title", spans: [{ field: "title", from: 0, text: "🍐" }] }]);
});

test("a block-relative remote range follows reordering and displays the authenticated AI initiator", () => {
  const doc = page(["a", "one"], ["b", "two"]);
  const payload = { anchor: cursorAt(doc, 6), head: cursorAt(doc, 8) };
  const cursor = readCursor(ai, payload);
  assert.ok(cursor);
  let label = "";
  const marks = cursorDecorations(page(["b", "two"], ["a", "one"]), [cursor], (key, args) => {
    label = key + "/" + args?.name;
    return label;
  }).find();
  assert.deepEqual(marks.map(mark => [mark.from, mark.to]), [[1, 3], [3, 3]]);
  assert.equal(label, "pages.realtime.ai/lee");
  assert.equal(readCursor(ai, null), null);
});

test("a teammate with an empty library joins by ID, materializes the accepted log once, and can join read-only without writing", async () => {
  const id = crypto.randomUUID(), from = page(["b", "start"]), next = page(["b", "start writing"]);
  const db = new DatabaseSync(":memory:");
  db.exec(PAGES_DATABASE.schema);
  const store = new PagesStore({ requests: requestsOver(db),
    get: (sql, args = []) => db.prepare(sql).get(...args),
    all: (sql, args = []) => db.prepare(sql).all(...args),
    run: (sql, args = []) => db.prepare(sql).run(...args),
  }, "project");
  let readOnly = true, writes = 0;
  const host = { projectId: () => "project", realtime: { open(room, after, receive) {
    assert.equal(room, id); assert.equal(after, 0);
    receive({ type: "op", id: "seed", seq: 1, participant: alice, value: { seed: from.toJSON(), title: "Notes" } });
    receive({ type: "op", id: "edit", seq: 2, participant: ai, value: { edits: pageEdits(from, next) } });
    receive({ type: "ready", readOnly });
    return { send() {}, close() {} };
  } } satisfies RealtimeBridge, async invokeAction(ref: { capability_id: string }, input: PlacementPutInput) {
    assert.equal(ref.capability_id, "pages.placement.put");
    writes++;
    store.putRecord(input.record, input.request_id, input.target_id);
  } };
  const context = { host, Editor: { readSharedPage }, api: async () => ({ document: store.get(id) }) };
  try {
    assert.equal((await readTeamPage(context, id)).title, "Notes");
    assert.equal(writes, 0); assert.equal(store.list().length, 0);
    readOnly = false;
    const local = await readTeamPage(context, id);
    assert.equal(local.id, id); assert.equal(writes, 1);
    assert.ok(schema.nodeFromJSON(local.body).eq(next));
    assert.equal(local.body.room_checkpoint, "edit");
    store.update(id, { title: "Locally renamed" });
    assert.equal((await readTeamPage(context, id)).title, "Locally renamed");
    assert.equal(store.list().length, 1);
  } finally { db.close(); }
});

test("TCO-RT-01: a disconnected editor queues human typing, merges missed server operations, and disables stale AI authorization", async () => {
  const base = page(["b", "ab"]);
  let receive!: (event: RealtimeEvent) => void, wake!: () => void;
  const reconnected = new Promise<void>(resolve => { wake = resolve; });
  const sent: RealtimeMessage[] = [], offsets: number[] = [];
  const host: { realtime: RealtimeBridge } = { realtime: { open(_room, after, listener) {
    offsets.push(after);
    receive = listener;
    if (offsets.length > 1) wake();
    return { send: frame => sent.push(frame), close() {} };
  } } };
  const view = { isDestroyed: false, state: EditorState.create({ doc: base }), dispatch(tr: Transaction) {
    const before = view.state;
    view.state = before.apply(tr);
    editorRoom(editor)?.updated(before.doc, view.state.doc, !before.selection.eq(view.state.selection));
  } };
  const editor = view;
  const close = connectPageEditor(editor, host, "document", () => {});
  try {
    await tick();
    receive({ type: "op", id: "seed", seq: 1, participant: alice, value: { seed: base.toJSON() } });
    receive({ type: "ready", readOnly: false, aiAllowed: true, participant: alice });
    await tick();
    const room = editorRoom(editor)!;
    assert.ok(room.canUseAi);
    receive({ type: "error", code: "UNAUTHORIZED" });
    await tick();
    assert.equal(room.writable, true);
    assert.equal(room.canUseAi, false);
    view.dispatch(view.state.tr.insertText("L", 2));
    assert.equal(await room.confirm(), "offline");
    await reconnected;
    assert.deepEqual(offsets, [0, 1]);
    receive({ type: "op", seq: 2, id: "remote", participant: ai, value: { edits: pageEdits(base, page(["b", "aRb"])) } });
    receive({ type: "ready", readOnly: false, aiAllowed: false, participant: alice });
    await tick();
    const pending = sent.find(frame => frame.type === "op");
    assert.ok(pending && !pending.ai);
    receive({ type: "op", seq: 3, id: pending.id, participant: alice, value: pending.value });
    await tick();
    assert.equal(view.state.doc.textContent, "aRLb");
    assert.equal(await room.confirm(), "confirmed");
    assert.equal(room.canUseAi, false);
  } finally { close(); }
});

test("the editor consumes room replay, shows/removes peer cursors, and sends accepted AI changes in attributed chunks", async () => {
  const initial = page(["a", "old"]);
  const sent: RealtimeMessage[] = [];
  let receive!: (event: RealtimeEvent) => void, locked = false, closed = false;
  const bridge: RealtimeBridge = { open(id, after, handler) {
    assert.equal(id, "document-17"); assert.equal(after, 0);
    receive = handler;
    return { send: frame => sent.push(frame), close: () => { closed = true; } };
  } };
  const view = {
    isDestroyed: false, state: EditorState.create({ doc: initial, plugins: [peerCursorPlugin()] }),
    dispatch(tr: Transaction) { view.state = view.state.apply(tr); },
  };
  const editor = view;
  const rejections: string[] = [];
  const close = connectPageEditor(editor, { realtime: bridge }, "document-17", state => { locked = state; }, undefined, {
    title: () => "", receiveTitle() {}, rejected: reason => rejections.push(reason),
  });
  await tick();
  assert.equal(locked, true);
  receive({ type: "ready", participant: alice, readOnly: false, aiAllowed: true });
  await tick();
  assert.equal(locked, false);
  const seed = sent.find(frame => frame.type === "op")!;
  receive({ type: "op", id: seed.id, seq: 1, participant: alice, value: seed.value });
  receive({ type: "presence", participant: ai, value: { anchor: cursorAt(initial, 1), head: cursorAt(initial, 3) } });
  await tick();
  assert.equal(peerCursors.getState(view.state)?.length, 1);
  const session = editorRoom(editor)!;
  session.aiPresence(true);
  session.aiWriting = true;
  const rewritten = page(["a", "new"], ["b", "another paragraph"]);
  session.updated(initial, rewritten, false);
  session.aiWriting = false;
  session.aiPresence(false);
  const chunks = sent.filter(frame => frame.type === "op" && frame.ai);
  assert.equal(chunks.length, 2);
  let confirmed = false;
  void session.confirm().then(result => { confirmed = result === "confirmed"; });
  await tick();
  assert.equal(confirmed, false, "the local store must not save an unacknowledged AI result");
  let seq = 1;
  for (const frame of chunks) {
    assert.equal(frame.type, "op");
    if (frame.type === "op") receive({ type: "op", id: frame.id, seq: ++seq, participant: ai, value: frame.value });
  }
  receive({ type: "leave", participant: ai });
  await tick();
  await tick();
  assert.equal(confirmed, true);
  assert.ok(view.state.doc.eq(rewritten));
  assert.equal(peerCursors.getState(view.state)?.length, 0);
  assert.ok(sent.some(frame => frame.type === "presence" && frame.ai && frame.value === null));
  assert.equal(pageOperations(initial, rewritten, false).length, 1);
  session.aiWriting = true;
  session.updated(rewritten, page(["a", "declined"], ["b", "another paragraph"]), false);
  session.aiWriting = false;
  const rejected = sent.at(-1)!;
  assert.equal(rejected.type, "op");
  if (rejected.type === "op") receive({ type: "error", code: "TEAM_AI_DENIED", id: rejected.id });
  await tick();
  assert.equal(session.writable, true);
  assert.equal(session.canUseAi, false);
  assert.ok(view.state.doc.eq(rewritten));
  assert.deepEqual(rejections, ["denied"]);
  receive({ type: "error", code: "INVALID_REALTIME_FRAME" });
  await tick();
  assert.deepEqual(rejections, ["denied", "invalid"]);
  receive({ type: "ready", readOnly: true, participant: alice });
  await tick();
  const prior = sent.length;
  assert.equal(locked, true);
  assert.equal(await session.confirm(), "read-only");
  session.aiPresence(true);
  session.updated(rewritten, initial, false);
  assert.equal(sent.length, prior);
  close();
  assert.equal(closed, true);
  assert.equal(await session.confirm(), "unconfirmed");
});

test("Pages coalesces cursor updates, sends the latest selection, and skips duplicate selections", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = page(["a", "abcd"]);
  const sent: RealtimeMessage[] = [];
  let receive!: (event: RealtimeEvent) => void;
  const bridge: RealtimeBridge = { open(_id, _after, handler) {
    receive = handler;
    return { send: frame => sent.push(frame), close() {} };
  } };
  const view = {
    isDestroyed: false, state: EditorState.create({ doc }),
    dispatch(tr: Transaction) { view.state = view.state.apply(tr); },
  };
  const close = connectPageEditor(view, { realtime: bridge }, "shared", () => {});
  t.after(close);
  await tick();
  receive({ type: "op", id: "seed", seq: 1, participant: alice, value: { seed: doc.toJSON() } });
  receive({ type: "ready", readOnly: false, participant: alice });
  await tick();
  const room = editorRoom(view)!;
  const presence = () => sent.filter(event => event.type === "presence");
  assert.equal(presence().length, 1);
  room.updated(doc, doc, true);
  t.mock.timers.tick(150);
  assert.equal(presence().length, 1);
  const move = (pos: number) => {
    view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, pos)));
    room.updated(doc, doc, true);
  };
  move(2);
  move(3);
  t.mock.timers.tick(149);
  assert.equal(presence().length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(presence().at(-1)?.value, { anchor: cursorAt(doc, 3), head: cursorAt(doc, 3) });
  assert.equal(presence().length, 2);
  move(4);
  close();
  t.mock.timers.tick(150);
  assert.equal(presence().length, 2);
});

test("Pages reloads unconfirmed operations by id but takes only surviving human input to Shelf", async t => {
  const home = mkdtempSync(join(tmpdir(),"room-reopen-"));
  t.after(()=>{ releaseHeldHomeSqlite(home); rmSync(home,{recursive:true,force:true}); });
  registerHomeTables(TEAM_PAGE_DRAFT_TABLES);
  ensureStorageSpace(home,teamStorageSpace("https://auth.test","work","t"));
  const owner = {actor_id:LOCAL_PERSON_ACTOR_ID,plugin_id:"external",install_id:"install",project_id:"p",realtime:true};
  const draft = (change?: RealtimeDraftChange) => {
    const result = teamPageDraft(home, owner, { key: "doc", room: true, ...(change ? { value: JSON.stringify(change) } : {}) });
    return JSON.parse(String("value" in result ? result.value ?? "[]" : "[]"));
  };
  const recovery = () => readSqliteStore(homeSqlitePath(home,"home"),db=>recoverPageDrafts(db).map(d=>d.text).sort());
  const base = page(["a","同段"]);
  const seed: RealtimeEvent = {type:"op",seq:1,id:"seed",participant:alice,value:{seed:base.toJSON(),title:"公共标题"}};
  async function mount(log: RealtimeEvent[]) {
    let receive!: (e:RealtimeEvent)=>void, title = "公共标题";
    const sent: Extract<RealtimeMessage,{type:"op"}>[] = [];
    const host = {
      realtime: {open(_id:string,_after:number,handler:typeof receive) {
        receive=handler; return {send(frame:RealtimeMessage){if(frame.type==="op")sent.push(frame);},close(){}};
      }},
      drafts: {teamRecovery:true as const,async read(){return null;},async write(){},async compareAndSwap(){return false;},
        async room(key:string,change?:RealtimeDraftChange){assert.equal(key,"doc");return draft(change);}},
    };
    const view = {isDestroyed:false,state:EditorState.create({doc:base}), dispatch(tr:Transaction) {
      const before=view.state;
      view.state=before.apply(tr);
      editorRoom(view)?.updated(before.doc,view.state.doc,false,[tr],tr.getMeta("test-input"));
    }};
    const close=connectPageEditor(view,host,"doc",()=>{},"seed",{title:()=>title, receiveTitle(value){title=value;},rejected(){assert.fail();}});
    t.after(close);
    await setImmediate();
    for(const event of log)receive(event);
    receive({type:"ready",participant:alice,readOnly:false,aiAllowed:true});
    await setImmediate();
    return {view,close,sent,receive,session:editorRoom(view)!,title:()=>title};
  }
  const first=await mount([seed]);
  first.receive({type:"disconnected"});
  await tick();
  const {view,session}=first;
  view.dispatch(view.state.tr.insertText("候选",2).setMeta("test-input","候选"));
  view.dispatch(view.state.tr.insertText("中文",2,4).setMeta("test-input","中文"));
  view.dispatch(view.state.tr.insertText("粘贴",4).setMeta("test-input","粘贴"));
  view.dispatch(view.state.tr.insertText("撤销",6).setMeta("test-input","撤销"));
  view.dispatch(view.state.tr.delete(6,8));
  session.setTitle("公共标题 🌿",{before:"公共标题",end:7,inserted:" 🌿"});
  assert.equal(await session.confirm(), "offline");
  assert.deepEqual(recovery(),["中文粘贴"," 🌿"].sort());
  const pending=draft();
  first.close();
  releaseHeldHomeSqlite(home);
  const remote:RealtimeEvent={type:"op",seq:2,id:"remote",participant:ai,value:{edits:pageEdits(base,page(["a","远同段"]))}};
  const second=await mount([seed,remote]);
  assert.equal(second.view.state.doc.textContent,"远同中文粘贴段");
  assert.equal(second.title(),"公共标题 🌿");
  assert.deepEqual(second.sent.map(op=>op.id),pending.map((row:{op:{id:string}})=>row.op.id));
  const [old,newer]=second.sent;
  second.receive({...old!,type:"op",seq:3,participant:alice});
  await setImmediate();
  assert.deepEqual(recovery(),["中文粘贴"," 🌿"].sort());
  second.receive({...newer!,type:"op",seq:4,participant:alice});
  await setImmediate();
  assert.deepEqual(recovery(),["粘贴"," 🌿"].sort());
  second.session.aiWriting=true;
  second.view.dispatch(second.view.state.tr.insertText("AI生成",1).setMeta("test-input","AI生成"));
  second.session.aiWriting=false;
  await setImmediate();
  assert.deepEqual(recovery(),["粘贴"," 🌿"].sort());
  let seq=4;
  for (const op of second.sent.slice(2)) second.receive({...op,type:"op",seq:++seq,participant:op.ai?ai:alice});
  await setImmediate();
  assert.equal(await second.session.confirm(), "confirmed");
  assert.deepEqual(draft(),[]);
  assert.deepEqual(recovery(),[]);
});

test("P1-09 shared Pages offline recovery tracks multi-paragraph, CRLF, Markdown, HTML, and title pastes while rejecting AI/remote text", async t => {
  const home = mkdtempSync(join(tmpdir(), "room-paste-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  registerHomeTables(TEAM_PAGE_DRAFT_TABLES);
  ensureStorageSpace(home, teamStorageSpace("https://auth.test", "work", "t"));
  const owner = { actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: "external", install_id: "install", project_id: "p", realtime: true };
  const draft = (change?: RealtimeDraftChange) => {
    const row = teamPageDraft(home, owner, {
      key: "paste-doc", room: true, ...(change ? { value: JSON.stringify(change) } : {}),
    });
    return JSON.parse(String("value" in row ? (row.value ?? "[]") : "[]"));
  };
  const recovery = () => readSqliteStore(homeSqlitePath(home, "home"), db => recoverPageDrafts(db).map(d => d.text).sort());

  const base = page(["a", "开头"]);
  const seed: RealtimeEvent = { type: "op", seq: 1, id: "seed", participant: alice, value: { seed: base.toJSON(), title: "原标题" } };
  let receive!: (e: RealtimeEvent) => void;
  let title = "原标题";
  const host = {
    realtime: {
      open(_id: string, _after: number, handler: typeof receive) {
        receive = handler;
        return { send() {}, close() {} };
      },
    },
    drafts: {
      teamRecovery: true as const,
      async read() { return null; },
      async write() {},
      async compareAndSwap() { return false; },
      async room(key: string, change?: RealtimeDraftChange) {
        assert.equal(key, "paste-doc");
        return draft(change);
      },
    },
  };
  const view = {
    isDestroyed: false,
    state: EditorState.create({ doc: base }),
    dispatch(tr: Transaction) {
      const before = view.state;
      view.state = before.apply(tr);
      editorRoom(view)?.updated(before.doc, view.state.doc, false, [tr], tr.getMeta("test-input"));
    },
  };
  const close = connectPageEditor(view, host, "paste-doc", () => {}, "seed", {
    title: () => title,
    receiveTitle(value) { title = value; },
    rejected() { assert.fail("unexpected rejection"); },
  });
  t.after(close);
  await setImmediate();
  receive(seed);
  receive({ type: "ready", participant: alice, readOnly: false, aiAllowed: true });
  await setImmediate();
  receive({ type: "disconnected" });
  await tick();

  const session = editorRoom(view)!;
  // 1. Multi-paragraph + CRLF paste: ProseMirror pastes an open Slice(1, 1) at cursor pos 3 while raw clipboard carried \r\n.
  const multiSlice = new Slice(page(["a", "第一段"], ["b", "第二段"]).content, 1, 1);
  const multiTr = view.state.tr.replace(3, 3, multiSlice).setMeta("test-input", "第一段\r\n第二段");
  view.dispatch(multiTr);

  // 2. HTML & Markdown formatted pastes: clipboard carried HTML tags or Markdown syntax; doc stores clean plain text.
  const posAfterSecond = view.state.doc.content.size - 1;
  view.dispatch(view.state.tr.insertText(" 重点说明", posAfterSecond).setMeta("test-input", "<strong> 重点说明</strong>"));
  const posAfterHtml = view.state.doc.content.size - 1;
  view.dispatch(view.state.tr.insertText(" 列表项", posAfterHtml).setMeta("test-input", "- **列表项**"));

  // 3. Title paste where InputEvent.data is null (derived from before/after + start/end boundaries).
  title = "原粘贴标题";
  session.setTitle(title, { before: "原标题", start: 1, end: 3, inserted: null });

  // 4. Unattributed / AI text must NOT enter recovery drafts.
  session.aiWriting = true;
  view.dispatch(view.state.tr.insertText("AI暗插", 1).setMeta("test-input", "AI暗插"));
  session.aiWriting = false;

  assert.equal(await session.confirm(), "offline");
  const storedRecovery = recovery();
  assert.ok(storedRecovery.some(text => text.includes("第一段") && text.includes("第二段")), `multi-paragraph CRLF paste recorded: ${JSON.stringify(storedRecovery)}`);
  assert.ok(storedRecovery.some(text => text.includes("重点说明")), `HTML paste recorded: ${JSON.stringify(storedRecovery)}`);
  assert.ok(storedRecovery.some(text => text.includes("列表项")), `Markdown paste recorded: ${JSON.stringify(storedRecovery)}`);
  assert.ok(storedRecovery.includes("粘贴"), `title paste with data:null recorded: ${JSON.stringify(storedRecovery)}`);
  assert.equal(storedRecovery.some(text => text.includes("AI暗插")), false, "AI text never enters recovery drafts");

  // 5. Shorter prefix-matching title replacement paste ("abab" selecting "ab" -> paste "a" -> "aab" with inserted: null),
  // contrasting with pure Backspace ("abab" cursor at 2 -> delete "b" -> "aab" with inserted: null).
  const words = new PendingWords();
  assert.deepEqual(
    words.title("paste-shorter", "aab", { before: "abab", start: 0, end: 1, inserted: null }),
    [{ id: "paste-shorter", spans: [{ field: "title", from: 0, text: "a" }] }],
    "shorter prefix-matching title paste with inserted:null records pasted 'a' instead of treating as pure deletion",
  );
  const delWords = new PendingWords();
  assert.deepEqual(
    delWords.title("backspace-b", "aab", { before: "abab", start: 2, end: 1, inserted: null }),
    [],
    "pure Backspace with inserted:null records no pasted text",
  );
});

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantMemoryCandidate } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryBoard, MemoryItem, MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { openTestHome } from "./fixtures/test-home.js";
import { changeMemoryPrefsByPage } from "./fixtures/memory-prefs.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageText } from "./fixtures/page-text.js";

const original = "通知先写时间", suggestion = "通知先写日期，再写  地点。", later = "通知后附地址", newest = "紧急通知请另寄一份";
async function fixture(t: TestContext) {
  const f = await openTestHome(t), { project_id } = await f.createProject("河岸放映会");
  const first = (await f.web.post<MemoryWriteResult>("/api/memory/items", { text: original, kind: "convention", spaces: [project_id] })).memory!;
  const service = memoryHostFor(f.host)!.service, actor_id = LOCAL_PERSON_ACTOR_ID;
  const proposed = await service.propose({ actor_id, project_id, consumer: "assistant", current_scene: "assistant", work: { work_id: "one", title: "写通知" } },
    { text: suggestion, kind: "convention", basis: "inferred", why: "提过两次", from: "work", supersedes: first.memory_id });
  const other = await service.propose({ actor_id, project_id, consumer: "assistant", current_scene: "assistant", work: { work_id: "one", title: "写通知" } },
    { text: "入口靠右", kind: "fact", basis: "inferred", why: "提过三次", from: "work" });
  const board = () => f.web.get<MemoryBoard>("/api/memory/board");
  const edit = (text: string) => f.web.post("/api/memory/change", { action: "update", memory_id: first.memory_id, expected_version: first.version, text });
  return { ...f, project_id, board, first, edit, proposed, other };
}

test("the memory board asks again for each change of the same original and leaves the next suggestion alone", async t => {
  const f = await fixture(t), { candidate_id, version } = f.proposed;
  const accept = "/api/memory/candidates/" + candidate_id + "/accept";
  await assert.rejects(f.web.post(accept, { expected_version: version }), { code: "memory.conflict" });
  const notices: string[] = [], sent: Array<{ expected_version: number; expected_target_version: number; operation_id: string }> = [];
  const request = (path: string, init?: { body: typeof sent[number] }) => {
    if (!init) return f.web.get(path);
    assert.equal(path, accept);
    sent.push(init.body);
    return f.web.post(path, init.body);
  };
  const realm = { crypto, Intl, URL, CustomEvent, document: new EventTarget(), t: { text: pageText("zh") },
    window: { molisToast: (text: string) => notices.push(text) }, molisWorkRequest: Object.assign(request, { text: (error: Error) => error.message }) };
  const { store, settle } = browserModule("memory/store", realm) as typeof import("../apps/workbench/src/browser/memory/store.js");
  const { askHtml } = browserModule("memory/asks", realm) as typeof import("../apps/workbench/src/browser/memory/asks.js");
  const displayed = (words: string) => {
    const board = store.board!, row = board.rows.find(item => item.memory_id === f.first.memory_id)!;
    assert.deepEqual(board.waiting?.map(item => item.candidate_id), [candidate_id, f.other.candidate_id]);
    assert.ok(askHtml(board, board.waiting).includes(realm.t.text("workbench.memory-page.ask-replace", { old: words, text: suggestion })));
    return { memoryVersion: String(version), memoryTargetVersion: String(row.version) };
  };
  await store.load();
  let seen = displayed(original);
  for (const next of [later, newest]) {
    await f.edit(next); // Each ordinary manual edit still succeeds, even from the first version.
    if (next === later) await store.load(); // The previous button can still be on screen.
    await settle(candidate_id, true, seen);
    assert.equal((await f.board()).rows[0]!.text, next);
    seen = displayed(next);
  }
  assert.equal(notices.length, 2);
  await settle(candidate_id, true, seen);
  assert.deepEqual(sent.map(one => one.expected_target_version), [1, 2, 3]);
  assert.equal(new Set(sent.map(one => one.operation_id)).size, 3);
  assert.deepEqual(store.board!.waiting?.map(item => item.candidate_id), [f.other.candidate_id]);
  await f.web.post(accept, sent[2]);
  assert.deepEqual((await f.board()).rows.map(row => [row.memory_id, row.text, row.version]), [[f.first.memory_id, suggestion, 4]]);
});

test("the Assistant compares only the selected correction again, leaves a disabled memory off and handles an unavailable original", async t => {
  const f = await fixture(t), text = pageText("zh");
  const candidates = () => f.web.get<{ candidates: AssistantMemoryCandidate[] }>("/api/assistant/memory-candidates").then(reply => reply.candidates);
  const project = "/projects/" + f.project_id, session = { curId: "one", signal: new AbortController().signal,
    project: { id: (await f.createProject("另一个项目")).project_id }, view: { memory_candidates: await candidates() } };
  const proposal = session.view.memory_candidates.find(one => one.candidate_id === f.proposed.candidate_id)!;
  assert.equal(proposal.supersedes, f.first.memory_id);
  assert.equal(JSON.stringify(proposal).includes(original), false);
  const calls: string[] = [];
  let offline = true;
  const ready = Promise.withResolvers<void>();
  const request = async (path: string) => {
    calls.push(path);
    assert.equal(path, project + "/api/memory/items/" + f.first.memory_id);
    if (offline) throw new Error("offline");
    return f.web.get<{ item: MemoryItem }>(path);
  };
  const realm = { t: { text }, molisWorkRequest: Object.assign(request, { text: (error: Error) => error.message }) };
  const { createSidePath } = browserModule("assistant/render", realm) as typeof import("../apps/workbench/src/browser/assistant/render.js");
  type Action = { label: string; run(): Promise<void> };
  const cards: Card[] = [];
  class Card {
    constructor(readonly shown: { title: string; sub: string; actions: Action[] }) {}
    get isConnected() { return cards.includes(this); }
    querySelector() { return null; }
    replaceWith(next: Card) { cards[cards.indexOf(this)] = next; ready.resolve(); }
  }
  const kit = {
    keepFocus: (_root: unknown, run: () => void) => run(),
    card: (shown: Card["shown"]) => new Card(shown),
    sideAct: (label: string, _name: string, run: Action["run"]) => ({ label, run }),
    stack: (nodes: Card[]) => nodes,
    paintBlock: (_root: unknown, _label: string, _icon: string, nodes: Card[]) => cards.splice(0, cards.length, ...nodes),
  };
  let missNextRead = false;
  const work = { work_id: "one", scope: { project_id: f.project_id } } as Parameters<ReturnType<typeof createSidePath>["renderAttention"]>[0];
  const panel = createSidePath({ session, kit, readText: text, blocks: { attention: { dataset: {} } }, host: {},
    api: (path: string, method: string, body: object, route: string) => {
      assert.equal(method, "POST"); assert.equal(route, project + "/api/assistant" + path); calls.push(path); return f.web.post(route, body);
    },
    reload: async () => { if (missNextRead) { missNextRead = false; return; } session.view.memory_candidates = await candidates(); panel.renderAttention(work); },
  } as unknown as Parameters<typeof createSidePath>[0]);
  panel.renderAttention(work);
  await ready.promise;
  const current = () => cards.find(item => item.shown.title.includes(suggestion))!.shown;
  const press = (key: string) => current().actions.find(button => button.label === text(key))!.run();
  assert.ok(current().sub.includes("offline"));
  const other = cards.find(card => card.shown.title.includes(f.other.text));
  assert.ok(other);
  offline = false;
  await press("workbench.memory-page.read-again");
  assert.equal(calls.length, 2);
  assert.ok(current().title.includes(original));
  const update = "workbench.memory-page.ask-yes-replace";
  await f.edit(later);
  await assert.rejects(press(update), { code: "memory.conflict" });
  assert.ok(current().title.includes(later));
  await f.web.post("/api/memory/change", { action: "disable", memory_id: f.first.memory_id });
  await assert.rejects(press(update), { code: "memory.conflict" });
  assert.ok(current().sub.includes(text("workbench.memory-page.correction-away")));
  assert.ok(other.isConnected, "a new comparison does not replace the next card");
  missNextRead = true;
  await press(update);
  const saved = cards.find(item => item.shown.title === text("workbench.memory-page.refresh-failed"))!;
  assert.deepEqual(Array.from(saved.shown.actions, button => button.label), [text("workbench.memory-page.read-again")]);
  await saved.shown.actions[0]!.run();
  assert.deepEqual((await f.board()).rows.map(row => [row.text, row.state]), [[suggestion, "disabled"]]);
  assert.deepEqual(session.view.memory_candidates.map(one => one.candidate_id), [f.other.candidate_id]);
  assert.equal(calls.filter(path => path.endsWith("/accept")).length, 3);
});

test("turning off project memory blocks the confirmation and dismissing it later changes no original", async t => {
  const f = await fixture(t), decision = { expected_version: f.proposed.version, expected_target_version: f.first.version };
  const root = "/api/memory/candidates/" + f.proposed.candidate_id;
  const toggle = (enabled: boolean) => changeMemoryPrefsByPage((path, body) => body ? f.web.post(path, body) : f.web.get(path),
    "project", { enabled }, "/projects/" + f.project_id);
  await toggle(false);
  await assert.rejects(f.web.post(root + "/accept", decision), { code: "memory.off" });
  await toggle(true);
  assert.deepEqual((await f.board()).waiting?.map(one => one.candidate_id), [f.proposed.candidate_id, f.other.candidate_id]);
  await f.edit(later);
  await f.web.post(root + "/discard", { expected_version: f.proposed.version });
  await assert.rejects(f.web.post(root + "/accept", decision), { code: "memory.invalid" });
  const board = await f.board();
  assert.deepEqual(board.waiting?.map(one => one.candidate_id), [f.other.candidate_id]);
  assert.deepEqual(board.rows.map(row => row.text), [later]);
});

test("a fixed correction shows both texts but cannot be applied to a later version", () => {
  const { correctionWords } = browserModule("memory/correction") as typeof import("../apps/workbench/src/browser/memory/correction.js");
  const old = { text: later, version: 2, state: "active" as const, expires_at: null };
  for (const lang of ["zh", "en", "ja"] as const) {
    const text = pageText(lang);
    const view = correctionWords(text, { text: suggestion, fixed_target_version: 1 }, old);
    assert.equal(view.canUpdate, false);
    assert.ok(view.title.includes(later) && view.title.includes(suggestion));
    assert.equal(view.note, text("workbench.memory.error.correction-expired"));
  }
});
